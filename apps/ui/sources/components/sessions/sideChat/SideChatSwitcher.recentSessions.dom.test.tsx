/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import {
  createPlainSessionByIdResponseFixture,
  createSessionFixture,
} from '@/dev/testkit/fixtures/sessionFixtures';
import { subscribeSideChatSessionRetirement } from '@/sync/domains/session/sideChatDeviceState';
import { t } from '@/text';
import { readUnreadSessionName } from '@/utils/sessions/sessionUtils';
import { createSideChatPresentation } from './sideChatPresentation';
import { SideChatSwitcher } from './SideChatSwitcher';

const router = vi.hoisted(() => ({
  navigate: null as
    | null
    | (((...args: unknown[]) => unknown) & { mock: { calls: unknown[][] } }),
}));

vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  const mock = createExpoRouterMock();
  router.navigate = mock.spies.navigate as never;
  return mock.module;
});
vi.mock('react-native', async () =>
  (
    await import('@/dev/testkit/render/measureWebLayout')
  ).createReactNativeWebLayoutMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('react-native-reanimated', async () => {
  const { View, ScrollView, Text } = await import('react-native');
  const { createReanimatedModuleMock } =
    await import('@/dev/testkit/mocks/reanimated');
  return createReanimatedModuleMock({
    hostComponents: { View, ScrollView, Text },
  });
});
vi.mock('@/utils/web/radixCjs', async () =>
  (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule(),
);
vi.mock('@/utils/web/reactDomCjs', async () => {
  const dom = await import('react-dom');
  return { requireReactDOM: () => dom };
});
vi.mock('react-native-keyboard-controller', () => ({
  KeyboardAvoidingView: (
    props: React.PropsWithChildren<Record<string, unknown>>,
  ) => React.createElement('div', props),
}));

it('lists recent Sessions and Bots inline from the Session pages, searches them and reaches the next page', async () => {
  const session = (id: string, name: string, bot = false) =>
    createSessionFixture({
      id,
      metadata: {
        name,
        host: 'runner',
        path: '/release',
        ...(bot ? { bot: { kind: 'bot' as const } } : {}),
      },
    });
  const firstPage = [
    session('active-chat', 'Fix settings modal remount'),
    session('reviewer', 'Code Reviewer', true),
    session('drafts', 'Persist composer drafts'),
  ];
  const secondPage = [session('notes', 'Release notes draft')];
  const { serveAccountHomes } =
    await import('@/dev/testkit/harness/actionHomesHttpHarness');
  const homes = await serveAccountHomes({
    homes: [
      {
        key: 'peer',
        serverUrl: 'https://side-chat-recent-peer.test',
        accountId: 'side-chat-recent-account',
      },
      {
        key: 'home',
        serverUrl: 'https://side-chat-recent.test',
        accountId: 'side-chat-recent-account',
      },
    ],
    route(request) {
      if (request.path !== '/v2/sessions') return undefined;
      const next = request.url.searchParams.get('cursor') === 'page-2';
      return Response.json({
        sessions: (next ? secondPage : firstPage).map(
          (row) => createPlainSessionByIdResponseFixture(row).session,
        ),
        nextCursor: next ? null : 'page-2',
        hasNext: !next,
      });
    },
  });
  const home = homes.homes.home!.id;
  const scope = { serverId: home, accountId: 'side-chat-recent-account' };
  const activeChat = { serverId: home, sessionId: 'active-chat' };
  const presentation = createSideChatPresentation(home, true);
  presentation.open(activeChat);
  presentation.open({ serverId: home, sessionId: 'unread-chat' });
  const unsubscribe = subscribeSideChatSessionRetirement(scope, presentation.retireSession);
  const { sync } = await import('@/sync/syncEngine');
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const open = vi.fn(async () => ({ status: 'applied' as const }));
  const close = vi.fn();
  const measure = vi
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockReturnValue({
      x: 100,
      y: 120,
      width: 200,
      height: 40,
      top: 120,
      left: 100,
      right: 300,
      bottom: 160,
      toJSON: () => ({}),
    });
  const node = (id: string) =>
    document.querySelector<HTMLElement>(
      `[data-testid="side-chat-switcher-${id}"]`,
    );
  const searchInput = () => document.querySelector<HTMLInputElement>(
    `input[placeholder="${t('sideChat.findSessionOrBot')}"]`,
  );
  const type = async (value: string) => {
    const input = searchInput();
    expect(input).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )!.set!.call(input, value);
      input!.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  function Harness() {
    const anchorRef = React.useRef<HTMLButtonElement>(null);
    const active = React.useSyncExternalStore(presentation.subscribeSwitcher, presentation.read, presentation.read);
    return (
      <>
        <button ref={anchorRef}>Switcher</button>
        <SideChatSwitcher
          anchorRef={anchorRef}
          active={active.map(chat => chat.address)}
          recents={presentation.readDevice().recents}
          serverId={home}
          open={open}
          onClose={close}
          onNew={vi.fn()}
        />
      </>
    );
  }
  try {
    await act(async () => root.render(<Harness />));
    await vi.waitFor(() => expect(node('recent-reviewer')).not.toBeNull());
    // One section of Sessions and Bots; the active chat is listed once, under Active.
    expect(node('recent-drafts')?.textContent).toContain(
      'Persist composer drafts',
    );
    expect(node('active-active-chat')).not.toBeNull();
    expect(node('recent-active-chat')).toBeNull();
    expect(node('active-unread-chat')?.textContent).toContain(readUnreadSessionName());
    expect(document.body.textContent).toContain(t('sideChat.recent'));
    // A Bot shows its face; an ordinary Session its Agent mark.
    expect(node('recent-reviewer-face')).not.toBeNull();
    expect(node('recent-drafts-face')).toBeNull();

    // A Session on a later page: search keeps More in reach, and the next page brings the match in.
    await type('release notes');
    expect(node('recent-notes')).toBeNull();
    expect(node('recent-more')).not.toBeNull();
    await act(async () => node('recent-more')?.click());
    await vi.waitFor(() => expect(node('recent-notes')).not.toBeNull());
    expect(node('recent-more')).toBeNull();
    await act(async () => node('recent-notes')?.click());
    expect(open.mock.calls).toEqual([[{ serverId: home, sessionId: 'notes' }]]);

    // All Sessions closes the switcher and goes to the Sessions destination.
    close.mockClear();
    await act(async () => node('all-sessions')?.click());
    expect(close).toHaveBeenCalledOnce();
    expect(router.navigate?.mock.calls.at(-1)?.[0]).toBe('/sessions');

    await type('');
    await act(async () => {
      const peerScope = { ...scope, serverId: homes.homes.peer!.id };
      sync.retireLocalSession(activeChat.sessionId, peerScope.serverId, { accountScope: peerScope });
    });
    expect(node('active-active-chat')).not.toBeNull();

    await act(async () => sync.retireLocalSession(activeChat.sessionId, home, { accountScope: scope }));
    expect(node('active-active-chat')).toBeNull();
    expect.soft(node('recent-active-chat')).toBeNull();
    expect(node('recent-reviewer')).not.toBeNull();
    expect(node('recent-notes')).not.toBeNull();

    await type(readUnreadSessionName());
    expect.soft(node('recent-active-chat')).toBeNull();
    open.mockClear();
    const input = searchInput()!;
    for (const key of ['End', 'Enter']) {
      await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
    }
    expect(open.mock.calls).toEqual([[{ serverId: home, sessionId: 'unread-chat' }]]);
    expect(
      homes.httpRequests.filter((request) => request.path === '/v2/sessions'),
    ).toHaveLength(2);
  } finally {
    unsubscribe();
    await act(async () => root.unmount());
    measure.mockRestore();
    await homes.dispose();
    container.remove();
  }
});

it('says No matches only once something was searched', async () => {
  const { serveAccountHomes } =
    await import('@/dev/testkit/harness/actionHomesHttpHarness');
  const homes = await serveAccountHomes({
    homes: [
      {
        key: 'home',
        serverUrl: 'https://side-chat-empty.test',
        accountId: 'side-chat-empty-account',
      },
    ],
    route: (request) =>
      request.path === '/v2/sessions'
        ? Response.json({ sessions: [], nextCursor: null, hasNext: false })
        : undefined,
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const measure = vi
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockReturnValue({
      x: 100,
      y: 120,
      width: 200,
      height: 40,
      top: 120,
      left: 100,
      right: 300,
      bottom: 160,
      toJSON: () => ({}),
    });
  function Harness() {
    const anchorRef = React.useRef<HTMLButtonElement>(null);
    return (
      <>
        <button ref={anchorRef}>Switcher</button>
        <SideChatSwitcher
          anchorRef={anchorRef}
          active={[]}
          recents={[]}
          serverId={homes.homes.home!.id}
          open={vi.fn(async () => ({ status: 'applied' as const }))}
          onClose={vi.fn()}
        />
      </>
    );
  }
  try {
    await act(async () => root.render(<Harness />));
    await vi.waitFor(() =>
      expect(
        homes.httpRequests.filter((request) => request.path === '/v2/sessions'),
      ).toHaveLength(1),
    );
    await act(async () => {});
    const input = document.querySelector<HTMLInputElement>(
      `input[placeholder="${t('sideChat.findSessionOrBot')}"]`,
    );
    expect(input).not.toBeNull();
    expect(document.body.textContent).not.toContain(t('common.noMatches'));
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )!.set!.call(input, 'zzz');
      input!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(t('common.noMatches')),
    );
  } finally {
    await act(async () => root.unmount());
    measure.mockRestore();
    await homes.dispose();
    container.remove();
  }
});
