/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { CurrentRouteLocationProvider } from '@/components/appShell/workspace/currentRouteLocation';
import { createSessionFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storageStore';
import { sessionListRuntimeClock } from '@/hooks/session/sessionListRuntimeClock';
import { createThemeFixture } from '@/dev/testkit/fixtures/themeFixtures';
import { t } from '@/text';
import {
  SideChatContextChip,
  SideChatSheetGrabber,
  SideChatWindowSurface,
  SideChatWindowTitle,
} from './SideChatWindowChrome';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);

it('names Home in an unpinned draft when there is no scoped record context', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(
      <CurrentRouteLocationProvider value={{ pathname: '/', params: {} }}>
        <SideChatContextChip pinTitle={{ current: null }} scope={{ serverId: 'home', accountId: 'account' }} />
      </CurrentRouteLocationProvider>,
    ));
    expect(container.querySelector('[data-testid="side-chat-window-context"]')?.textContent).toBe(`${t('sideChat.followsScreen')}${t('common.home')}`);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it('updates two minimized bars from Session rows without scheduling a clock wake', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const subscribeWake = vi.spyOn(sessionListRuntimeClock, 'subscribeWake');
  const serverId = 'side-chat-chrome-status-home';
  const first = { serverId, sessionId: 'first-chat' };
  const second = { serverId, sessionId: 'second-chat' };
  const previous = storage.getState();
  const setWorking = (working: string) => {
    const now = Date.now();
    storage.setState({
      profileScope: { serverId, accountId: 'account' },
      sessionListRowsByServerId: {
        [serverId]: {
          [first.sessionId]: createSessionListRenderableSessionFixture({
            id: first.sessionId, active: true, activeAt: now, thinking: working === first.sessionId, thinkingAt: now,
          }),
          [second.sessionId]: createSessionListRenderableSessionFixture({
            id: second.sessionId, active: true, activeAt: now, thinking: working === second.sessionId, thinkingAt: now,
          }),
        },
      },
    });
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    setWorking(first.sessionId);
    await act(async () => root.render(<>
      <div id="first"><SideChatWindowTitle address={first} compact title="First chat" /></div>
      <div id="second"><SideChatWindowTitle address={second} compact title="Second chat" /></div>
    </>));
    const workLabel = t('status.working');
    const firstBar = container.querySelector('#first');
    const secondBar = container.querySelector('#second');
    expect(firstBar?.textContent).toContain(workLabel);
    expect(secondBar?.textContent).not.toContain(workLabel);
    await act(async () => setWorking(second.sessionId));
    expect(firstBar?.textContent).not.toContain(workLabel);
    expect(secondBar?.textContent).toContain(workLabel);
    expect.soft(subscribeWake).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    await act(async () => root.unmount());
    storage.setState(previous);
    container.remove();
    subscribeWake.mockRestore();
    vi.useRealTimers();
  }
});

it('shows the saved record pin when reopening an existing Side Chat without a new pin', async () => {
  const scope = { serverId: 'side-chat-pinned-home', accountId: 'account' };
  const address = { serverId: scope.serverId, sessionId: 'pinned-chat' };
  const previous = storage.getState();
  const base = createSessionFixture({ id: address.sessionId, serverId: address.serverId });
  const putSession = (serverId: string) => storage.setState({
    sessions: {
      [address.sessionId]: {
        ...base,
        serverId,
        metadata: { ...base.metadata!, sideChatUiRouteV1: {
          rendererId: 'previous-renderer', recordPin: { kind: 'artifact', id: 'release-notes' },
        } },
      },
    },
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const context = () => container.querySelector('[data-testid="side-chat-window-context"]')?.textContent;
  try {
    putSession(scope.serverId);
    await act(async () => root.render(
      <CurrentRouteLocationProvider value={{ pathname: '/', params: {} }}>
        <SideChatContextChip pinTitle={{ current: null }} scope={scope} address={address} />
      </CurrentRouteLocationProvider>,
    ));
    // The pinned record is not mounted here: the chip says so instead of reading as a live target.
    expect(context()).toBe(`${t('projects.groups.pinned')}${t('sideChat.notOnScreen')}`);
    await act(async () => putSession('different-home'));
    expect(context()).toBe(`${t('sideChat.followsScreen')}${t('common.home')}`);
  } finally {
    await act(async () => root.unmount());
    storage.setState(previous);
    container.remove();
  }
});

it('lets a tap or assistive technology step the phone sheet between its detents', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const changes: string[] = [];
  function Harness() {
    const [large, setLarge] = React.useState(false);
    return (
      <SideChatSheetGrabber
        large={large}
        sheetHeightPx={400}
        onChange={(change) => {
          changes.push(change);
          setLarge(change === 'large');
        }}
      />
    );
  }
  const grabber = () =>
    document.querySelector<HTMLElement>(
      '[data-testid="side-chat-sheet-grabber"]',
    );
  try {
    await act(async () => root.render(<Harness />));
    expect(grabber()?.getAttribute('role')).toBe('button');
    expect(grabber()?.getAttribute('aria-expanded')).toBe('false');
    await act(async () => grabber()?.click());
    expect(grabber()?.getAttribute('aria-expanded')).toBe('true');
    await act(async () => grabber()?.click());
    expect(changes).toEqual(['large', 'medium']);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each(['touch', 'mouse'] as const)('steps the phone sheet with a vertical %s drag on the grabber', async (kind) => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const changes: string[] = [];
  const names = kind === 'touch' ? ['touchstart', 'touchmove', 'touchend'] : ['mousedown', 'mousemove', 'mouseup'];
  const drag = async (large: boolean, distance: number) => {
    await act(async () => root.render(
      <SideChatSheetGrabber large={large} sheetHeightPx={400} onChange={(change) => changes.push(change)} />,
    ));
    const target = document.querySelector('[data-testid="side-chat-sheet-grabber"]')!.querySelector('[aria-hidden="true"]')!;
    // A gesture reads its moves by their time, so each event gets its own.
    const send = async (type: string, y: number) => {
      await new Promise(resolve => setTimeout(resolve, 10));
      const point = { clientX: 180, clientY: y, pageX: 180, pageY: y, identifier: 1, target, force: 0 };
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 180, clientY: y, button: 0, buttons: type === 'mouseup' ? 0 : 1 });
      if (kind === 'touch') Object.defineProperties(event, {
        touches: { value: type === 'touchend' ? [] : [point] }, targetTouches: { value: type === 'touchend' ? [] : [point] }, changedTouches: { value: [point] },
      });
      target.dispatchEvent(event);
    };
    await act(async () => {
      await send(names[0]!, 300);
      for (let step = 1; step <= 8; step += 1) await send(names[1]!, 300 + (distance * step) / 8);
      await send(names[2]!, 300 + distance);
    });
  };
  try {
    await drag(false, -200);
    await drag(true, 200);
    await drag(false, 200);
    expect(changes).toEqual(['large', 'medium', 'minimize']);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it('titles a window from the live Session row and keeps its content inside one floating surface', async () => {
  const home = 'side-chat-chrome-test-home';
  const address = { serverId: home, sessionId: 'session' };
  const previous = storage.getState();
  const setRow = (name: string) =>
    storage.setState({
      profileScope: { serverId: home, accountId: 'account' },
      sessionListRowsByServerId: {
        [home]: {
          [address.sessionId]: createSessionListRenderableSessionFixture({
            id: address.sessionId,
            metadata: { name, host: 'runner', path: '/workspace/launch' },
          }),
        },
      },
    });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const surface = () =>
    document.querySelector<HTMLElement>('[data-testid="side-chat-window"]');
  try {
    setRow('Launch Carousel copy');
    await act(async () =>
      root.render(
        <SideChatWindowSurface shape="window" focused testID="side-chat-window">
          <SideChatWindowTitle address={address} title="Launch Carousel copy" />
          <span data-testid="side-chat-body">body</span>
        </SideChatWindowSurface>,
      ),
    );
    expect(surface()?.textContent).toContain('Launch Carousel copy');
    expect(
      surface()?.querySelector('[data-testid="side-chat-body"]'),
    ).not.toBeNull();
    // The title carries the theme's own ink. Text has no default colour, so without it a dark surface showed the
    // browser's black (W5 real-Chromium QA).
    const title = [...(surface()?.querySelectorAll<HTMLElement>('*') ?? [])].find(
      (node) => node.childElementCount === 0 && node.textContent === 'Launch Carousel copy',
    );
    const ink = document.createElement('span');
    ink.style.color = createThemeFixture().colors.text.primary;
    expect(title?.style.color).toBe(ink.style.color);
    await act(async () =>
      root.render(
        <SideChatWindowSurface shape="window" focused testID="side-chat-window">
          <SideChatWindowTitle
            address={address}
            title="Launch Carousel copy"
            note="The composer is on this page."
          />
        </SideChatWindowSurface>,
      ),
    );
    expect(surface()?.textContent).toContain('The composer is on this page.');
  } finally {
    await act(async () => root.unmount());
    storage.setState(previous);
    container.remove();
  }
});

it('says whose turns read the screen: nobody for a viewer, only this person on a Bot or a shared Session', async () => {
  const scope = { serverId: 'side-chat-reach-home', accountId: 'account' };
  const address = { serverId: scope.serverId, sessionId: 'reach-chat' };
  const previous = storage.getState();
  const put = (overrides: Parameters<typeof createSessionFixture>[0]) => storage.setState({
    sessions: { [address.sessionId]: createSessionFixture({ id: address.sessionId, serverId: scope.serverId, ...overrides }) },
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const chip = () => container.querySelector('[data-testid="side-chat-window-context"]')?.textContent ?? null;
  const note = () => container.querySelector('[data-testid="side-chat-window-context-note"]')?.textContent ?? null;
  try {
    put({});
    await act(async () => root.render(
      <CurrentRouteLocationProvider value={{ pathname: '/', params: {} }}>
        <SideChatContextChip pinTitle={{ current: null }} scope={scope} address={address} />
      </CurrentRouteLocationProvider>,
    ));
    // The owner's own Session: only the place it follows.
    expect(chip()).toBe(`${t('sideChat.followsScreen')}${t('common.home')}`);
    expect(note()).toBeNull();
    // Access this device has not read yet is not a fact about who sees the screen.
    await act(async () => put({ access: null }));
    expect(chip()).toBe(`${t('sideChat.followsScreen')}${t('common.home')}`);
    await act(async () => put({ accessLevel: 'view' }));
    expect(chip()).toBe(t('sideChat.screenNotShared'));
    expect(note()).toBeNull();
    await act(async () => put({ accessLevel: 'edit' }));
    expect(chip()).toBe(`${t('sideChat.followsScreen')}${t('common.home')}`);
    expect(note()).toBe(t('sideChat.onlyYourTurns'));
    const owned = createSessionFixture({ id: address.sessionId, serverId: scope.serverId });
    await act(async () => put({ metadata: { ...owned.metadata!, bot: { kind: 'bot' } } }));
    expect(note()).toBe(t('sideChat.onlyYourTurns'));
  } finally {
    await act(async () => root.unmount());
    storage.setState(previous);
    container.remove();
  }
});
