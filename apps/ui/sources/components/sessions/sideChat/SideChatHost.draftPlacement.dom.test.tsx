/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const scope = vi.hoisted(() => ({ serverId: 'home', accountId: 'acct-1' }));

vi.mock('react-native', async () => ({
  ...await vi.importActual<typeof import('react-native-web')>('react-native-web'),
  useWindowDimensions: () => ({ width: 1440, height: 940, scale: 1, fontScale: 1 }),
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => {
  const { View, ScrollView, Text } = await import('react-native');
  return (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
});
vi.mock('@/utils/web/reactDomCjs', async () => {
  const dom = await import('react-dom');
  return { requireReactDOM: () => dom };
});
vi.mock('./SideChatFloatingFrame', async () => import('./SideChatFloatingFrame.web'));
// The New Session composer is its own owner; this file reads the params the Side Chat hands it.
vi.mock('./SideChatDraft', () => ({
  SideChatDraft: ({ params }: { params?: Record<string, unknown> }) =>
    <div data-testid="mock-side-chat-draft" data-params={JSON.stringify(params ?? {})} />,
}));
vi.mock('@/components/sessions/panes/SessionInPane', () => ({ SessionInPane: () => null }));
vi.mock('@/components/sessions/presentation/sessionComposerPresentationTargets', () => ({ useSideChatBodyTakenOver: () => false }));
vi.mock('@/sync/store/hooks', async importOriginal => {
  return {
    ...await importOriginal<typeof import('@/sync/store/hooks')>(),
    useSessionDisplayNameSource: () => null,
    useSessionSelector: () => undefined,
  };
});
vi.mock('@/components/ui/layout/useChromeSafeAreaInsets', () => ({
  useChromeSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock('./useSideChatSwitcherShortcut', () => ({ useSideChatSwitcherShortcut: () => {} }));

import { CurrentUiContextProvider, useOptionalCurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { CurrentRouteLocationProvider } from '@/components/appShell/workspace/currentRouteLocation';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { storage } from '@/sync/domains/state/storage';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { setFocusedSessionId } from '@/sync/domains/session/sessionSurfaceVisibility';
import { SideChatHost } from './SideChatHost';
import { SideChatContext } from './SideChatProvider';
import { SideChatTitleStripLauncherSlot } from './sideChatLauncherReserve';

const machine: Machine = {
  id: 'machine-1', seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 10, revokedAt: null,
  metadata: { host: 'tester.local', platform: 'darwin', happyCliVersion: '0.0.0-test', happyHomeDir: '/Users/tester/.happier', homeDir: '/Users/tester' },
  metadataVersion: 1, daemonState: null, daemonStateVersion: 1,
};
// The Session a person was last in, so a last-used folder exists to be wrongly offered.
const viewed = createSessionFixture({ id: 'viewed', serverId: 'home', updatedAt: 50,
  metadata: { path: '/Users/tester/project', host: 'tester.local', homeDir: '/Users/tester', machineId: 'machine-1' } as never });
// A no-folder Session: Happier allocated its private folder, so it has a Machine and no folder of its own.
const privateFolder = createSessionFixture({ id: 'private', serverId: 'home', updatedAt: 40,
  metadata: { path: '/Users/tester/.happier/private/a1', host: 'tester.local', homeDir: '/Users/tester', machineId: 'machine-1',
    sessionDirectoryV1: { v: 1, kind: 'managed' } } as never });

const previousState = storage.getState();
afterEach(() => {
  setFocusedSessionId(null);
  storage.setState(previousState, true);
});

type Entry = 'Action draft' | 'New Chat';

async function openSideChat(
  entry: Entry,
  onScreen: SessionAddress | null,
  params: { draftId: string; path?: string } = { draftId: 'draft-1' },
): Promise<Record<string, unknown>> {
  storage.setState({ sessions: { viewed, private: privateFolder }, machines: { 'machine-1': machine } });
  const location = onScreen
    ? { pathname: `/session/${onScreen.sessionId}`, params: { id: onScreen.sessionId } }
    : { pathname: '/', params: {} };
  setFocusedSessionId(onScreen?.sessionId ?? null, onScreen?.serverId);
  let context: React.ContextType<typeof SideChatContext> = null;
  let readCurrentSessionAddress: (() => SessionAddress | null) | undefined;
  function Capture() {
    context = React.useContext(SideChatContext);
    readCurrentSessionAddress = useOptionalCurrentUiContextReader()?.readCurrentSessionAddress;
    return null;
  }
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const account = await activateStorageAccountScope(scope);
  try {
    await act(async () => {
      root.render(
        <CurrentRouteLocationProvider value={location}>
          <MainAppTabStateProvider>
            <AppPaneProvider>
              <PluginSurfaceFocusEligibilityProvider active currentUiContextActive>
                <CurrentUiContextProvider>
                  <SideChatHost enabled><Capture /><SideChatTitleStripLauncherSlot /></SideChatHost>
                </CurrentUiContextProvider>
              </PluginSurfaceFocusEligibilityProvider>
            </AppPaneProvider>
          </MainAppTabStateProvider>
        </CurrentRouteLocationProvider>,
      );
    });
    expect(readCurrentSessionAddress?.()).toEqual(onScreen);
    if (entry === 'Action draft') {
      await act(async () => { expect(context!.openDraft(scope, { params })).toBe(true); });
    } else {
      const launcher = container.querySelector<HTMLElement>('[data-testid="side-chat-launcher"]');
      expect(launcher, 'the Side Chat launcher').not.toBeNull();
      await act(async () => { launcher!.click(); });
      await act(async () => { await vi.dynamicImportSettled(); });
      const newChat = await vi.waitFor(() => {
        const button = document.querySelector<HTMLElement>('[data-testid="side-chat-switcher-new"]');
        expect(button, 'New Chat in the Switcher').not.toBeNull();
        return button!;
      });
      await act(async () => { newChat.click(); });
    }
    await act(async () => { await vi.dynamicImportSettled(); });
    const draft = container.querySelector<HTMLElement>('[data-testid="mock-side-chat-draft"]');
    expect(draft, 'the draft opened').not.toBeNull();
    return JSON.parse(draft!.dataset.params!);
  } finally {
    try {
      await act(async () => root.unmount());
    } finally {
      account.dispose();
      container.remove();
    }
  }
}

describe('a new Side Chat draft (owner ruling 2026-12-15)', () => {
  it.each<Entry>(['Action draft', 'New Chat'])('opened from a Session (%s) starts in that Session\'s folder on its Machine', async (entry) => {
    const params = await openSideChat(entry, { serverId: 'home', sessionId: 'viewed' });
    expect(params).toMatchObject({ machineId: 'machine-1', path: '/Users/tester/project' });
    expect(params.directoryKind).toBeUndefined();
    if (entry === 'Action draft') expect(params.draftId).toBe('draft-1');
  });

  it.each<Entry>(['Action draft', 'New Chat'])('opened from a no-folder Session (%s) keeps its Machine and has no folder', async (entry) => {
    const params = await openSideChat(entry, { serverId: 'home', sessionId: 'private' });
    expect(params).toMatchObject({ machineId: 'machine-1', directoryKind: 'managed' });
    expect(params.path).toBeUndefined();
    expect(params.directory).toBeUndefined();
  });

  it.each<Entry>(['Action draft', 'New Chat'])('opened anywhere else (%s) starts with no folder, not the last-used one', async (entry) => {
    const params = await openSideChat(entry, null);
    expect(params).toMatchObject({ directoryKind: 'managed' });
    expect(params.machineId).toBeUndefined();
    expect(params.path).toBeUndefined();
    expect(params.directory).toBeUndefined();
  });

  it('keeps the place a seed names for itself', async () => {
    const params = await openSideChat('Action draft', { serverId: 'home', sessionId: 'viewed' }, { draftId: 'd', path: '/elsewhere' });
    expect(params).toMatchObject({ draftId: 'd', path: '/elsewhere' });
    expect(params.machineId).toBeUndefined();
    expect(params.directoryKind).toBeUndefined();
  });
});
