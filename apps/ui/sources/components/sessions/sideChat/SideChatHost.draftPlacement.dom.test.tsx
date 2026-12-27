/** @vitest-environment jsdom */
import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { SIDE_CHAT_ACTION_IDS } from '@happier-dev/protocol/actions/sideChatActionIds';

const scope = vi.hoisted(() => ({ serverId: 'home', accountId: 'acct-1' }));

vi.mock('react-native', async () => ({
  ...await vi.importActual<typeof import('react-native-web')>('react-native-web'),
  useWindowDimensions: () => ({ width: 1440, height: 940, scale: 1, fontScale: 1 }),
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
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
// It reports its composer band as the real draft does, from a layout jsdom doesn't have.
vi.mock('./SideChatDraft', async () => {
  const { ReportComposerBandHeightContext } = await import('@/components/sessions/keyboardAvoidance/ComposerKeyboardContext');
  return {
    SideChatDraft: ({ params }: { params?: Record<string, unknown> }) => {
      const report = React.useContext(ReportComposerBandHeightContext);
      React.useEffect(() => { report?.(200); }, [report]);
      return <div data-testid="mock-side-chat-draft" data-params={JSON.stringify(params ?? {})} />;
    },
  };
});
vi.mock('@/components/sessions/panes/SessionInPane', () => ({ SessionInPane: () => null }));
vi.mock('@/components/sessions/presentation/sessionComposerPresentationTargets', async importOriginal => ({
  ...await importOriginal<typeof import('@/components/sessions/presentation/sessionComposerPresentationTargets')>(),
  useSideChatBodyTakenOver: () => false,
}));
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

import { CurrentUiContextProvider, useOptionalCurrentUiContextReader, usePublishCurrentUiContext } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { CurrentRouteLocationProvider } from '@/components/appShell/workspace/currentRouteLocation';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { readNewSessionDraftProjectionFromRepository, writeNewSessionDraftToRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { createPluginOpenSideChatHostApiHandler } from '@/components/plugins/surfaces/pluginOpenNewSessionHostApi';
import { createNewSessionComposerDocumentOwner } from '@/components/sessions/composer/newSessionComposerDocumentOwner';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { readPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { createSessionFixture, createSessionOwnerViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installBrowserStorageLockBoundary } from '@/dev/testkit/harness/browserStorageLockBoundary';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { storage } from '@/sync/domains/state/storage';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { t } from '@/text';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { setFocusedSessionId } from '@/sync/domains/session/sessionSurfaceVisibility';
import { prepareLocalSessionDraftScope } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { useFloatingChromeClearance } from '@/components/ui/layout/useFloatingChromeClearance';
import { SessionCockpitChromeRegistryProvider, useSessionCockpitComposerRects } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { SideChatHost } from './SideChatHost';
import { SideChatContext } from './SideChatProvider';
import { invokeSideChatAction } from './sideChatActionOwner';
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

it('opens and reopens the saved Campaign Project in Side Chat while another Project is selected', async () => {
  const { default: socialPosts } = await import('@happier-dev/plugins-social/happier-plugin-ui/social-posts-native');
  const restoreBrowserLocks = installBrowserStorageLockBoundary();
  const account = await activateStorageAccountScope(scope);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const campaignProject = { machineId: 'campaign-machine', directory: '/work/release' };
  const linkedAccount = { accountId: 'alice', service: { pluginId: 'happier.social', localId: 'x' } };
  const rows = ['first', 'second'].map(id => ({
    id, account: linkedAccount, campaign: 'spring-release', parts: [{ text: id }],
    scheduledAt: Date.now() + 86_400_000, outcome: null,
    automation: { automationId: id, enabled: true, missedSchedules: [], project: campaignProject },
  }));
  let sideChat: React.ContextType<typeof SideChatContext> = null;
  let page: PluginUiTestkit | undefined;
  function Capture() { sideChat = React.useContext(SideChatContext); return null; }
  try {
    await prepareLocalSessionDraftScope(scope);
    await act(async () => root.render(
      <CurrentRouteLocationProvider value={{ pathname: '/projects/other', params: { id: 'other' } }}>
        <MainAppTabStateProvider><AppPaneProvider><PluginSurfaceFocusEligibilityProvider active currentUiContextActive>
          <CurrentUiContextProvider><SideChatHost enabled><Capture /></SideChatHost></CurrentUiContextProvider>
        </PluginSurfaceFocusEligibilityProvider></AppPaneProvider></MainAppTabStateProvider>
      </CurrentRouteLocationProvider>,
    ));
    const lifetime = captureActiveServerAccountScopeLifetime();
    expect(lifetime?.scope).toEqual(scope);
    const pluginId = 'happier.social';
    const contributionLocalId = 'social-posts-native';
    const open = createPluginOpenSideChatHostApiHandler({ pluginId, contributionLocalId,
      accountLifetime: lifetime!, isCurrent: () => true, sideChat: sideChat!,
      readRecordRef: () => undefined,
    });
    const opens = vi.fn(open);
    await act(async () => {
      page = await createPluginUiTestkit({
        identity: { instanceId: 'social-campaigns', mountNonce: 'mount-1' },
        authorPlugin: { id: pluginId, version: '0.0.0' },
        surface: context => socialPosts({ ...context, activity: { active: true } }),
        surfaceContext: createSurfaceContextFixture({ accountScope: lifetime!.scope, locale: 'en-US', platform: 'web' }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        launchInput: { view: 'campaigns' },
        handlers: {
          executeAction: ({ action }) => {
            const id = typeof action === 'string' ? action : action.localId;
            if (id === 'connectedServices.accounts.list') return {
              accounts: [{ account: { ref: linkedAccount, displayName: 'Alice', status: 'connected' } }],
            };
            if (id === 'scheduled-list') return { items: rows, nextCursor: null };
            return null;
          },
          openSideChat: async ({ request }) => {
            const refusal = await opens({
              version: 1, method: 'openSideChat', payload: request, requestId: 'draft-from-campaign',
              surface: { pluginId, contributionId: contributionLocalId, surfaceId: 'social-posts',
                placement: 'appSurface', platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [] },
            });
            expect(refusal).toBeNull();
          },
        },
      });
    });
    await page!.press(await vi.waitFor(async () => {
      const button = (await page!.getAllByRole('button')).find(({ name }) => name?.includes('spring-release'));
      expect(button).toBeDefined();
      return button!;
    }));
    const draftIds = new Set<string>();
    for (let attempt = 0; attempt < 2; attempt++) {
      const buttons = await page!.getAllByRole('button', { name: 'Draft with agent' });
      await page!.press(buttons.at(-1)!);
      await act(async () => { await vi.dynamicImportSettled(); });
      expect(opens).toHaveBeenLastCalledWith(expect.objectContaining({ payload: { kind: 'seed', seed: expect.objectContaining({
        placement: { kind: 'exactTarget', serverId: scope.serverId, ...campaignProject },
      }) } }));
      const element = container.querySelector<HTMLElement>('[data-testid="mock-side-chat-draft"]');
      const params = JSON.parse(element?.dataset.params ?? '{}');
      const draft = readNewSessionDraftProjectionFromRepository({ scope, draftId: params.draftId })?.draft;
      expect(draft).toMatchObject({ selectedMachineId: campaignProject.machineId, selectedPath: campaignProject.directory });
      expect(params).toMatchObject({ machineId: campaignProject.machineId, spawnServerId: scope.serverId });
      draftIds.add(params.draftId);
      expect(params.directoryKind).toBeUndefined();
    }
    expect(draftIds.size).toBe(2);
  } finally {
    await page?.dispose();
    await act(async () => root.unmount());
    container.remove();
    account.dispose();
    restoreBrowserLocks();
  }
});

it.each(['person', 'Action'] as const)('keeps a pinned record title when the editor leaves and the %s docks the chat', async caller => {
  const restoreBrowserLocks = installBrowserStorageLockBoundary();
  const recordRef = { kind: 'artifact', id: 'launch-announcement' };
  const prompt = 'Review the launch announcement.';
  function Editor() {
    usePublishCurrentUiContext(React.useMemo(() => ({ recordRef, recordScope: scope,
      entity: { kind: 'artifact', label: 'Launch announcement' } }), []));
    return null;
  }
  let context: React.ContextType<typeof SideChatContext> = null;
  function Capture() { context = React.useContext(SideChatContext); return null; }
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const account = await activateStorageAccountScope(scope);
  const render = (mounted: boolean) => act(async () => root.render(
    <CurrentRouteLocationProvider value={{ pathname: '/artifacts/launch-announcement', params: { id: 'launch-announcement' } }}>
      <MainAppTabStateProvider>
        <AppPaneProvider>
          <PluginSurfaceFocusEligibilityProvider active currentUiContextActive>
            <CurrentUiContextProvider>
              <SideChatHost enabled><Capture />{mounted ? <Editor /> : null}</SideChatHost>
            </CurrentUiContextProvider>
          </PluginSurfaceFocusEligibilityProvider>
        </AppPaneProvider>
      </MainAppTabStateProvider>
    </CurrentRouteLocationProvider>,
  ));
  const chip = () => container.querySelector('[data-testid="side-chat-window-context"]')?.textContent;
  const draftText = () => {
    const element = container.querySelector<HTMLElement>('[data-testid="mock-side-chat-draft"]');
    const draftId: string = JSON.parse(element?.dataset.params ?? '{}').draftId;
    return createNewSessionComposerDocumentOwner({ scope, ref: { kind: 'newSession', instanceId: draftId } }).read().document.text;
  };
  const away = `${t('projects.groups.pinned')}Launch announcement · ${t('sideChat.notOnScreen')}`;
  const actionContext = { surface: 'agent', authority: 'account_automation', serverId: scope.serverId,
    runtimeAccountId: scope.accountId } as const;
  const target = { serverId: scope.serverId, draft: true };
  const draftSwitch = (change: { placement: 'floating' | 'docked' } | { minimize: true } | Record<string, never>) =>
    act(async () => {
      expect(await invokeSideChatAction(SIDE_CHAT_ACTION_IDS.switch, { target, ...change }, actionContext))
        .toEqual({ status: 'applied' });
    });
  try {
    if (caller === 'Action') await prepareLocalSessionDraftScope(scope);
    await render(true);
    const sideChat = context as React.ContextType<typeof SideChatContext>;
    const savedPlacement = sideChat!.presentation!.readDevice().placement;
    await act(async () => {
      if (caller === 'person') {
        expect(sideChat!.openDraft(scope, { params: { draftId: 'pinned-draft' }, recordRef })).toBe(true);
      } else {
        const request = { fresh: true, serverId: scope.serverId, record: recordRef, prompt };
        expect(await invokeSideChatAction(SIDE_CHAT_ACTION_IDS.open, request, {
          ...actionContext, runtimeAccountId: 'another-account',
        })).toMatchObject({ status: 'unavailable' });
        expect(chip()).toBeUndefined();
        expect(await invokeSideChatAction(SIDE_CHAT_ACTION_IDS.open, request, actionContext))
          .toEqual({ status: 'applied' });
      }
    });
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(chip()).toBe(`${t('projects.groups.pinned')}Launch announcement`);
    if (caller === 'Action') expect(draftText()).toBe(prompt);
    await render(false);
    expect(chip()).toBe(away);
    if (caller === 'person') {
      const dock = container.querySelector<HTMLElement>(`[aria-label="${t('sideChat.dock')}"]`);
      expect(dock, 'the Dock control').not.toBeNull();
      await act(async () => { dock!.click(); });
    } else {
      await draftSwitch({ placement: 'docked' });
      expect(container.querySelector('[data-testid="side-chat-draft-docked"]')).not.toBeNull();
      await draftSwitch({ placement: 'floating' });
      expect(container.querySelector('[data-testid="side-chat-draft-docked"]')).toBeNull();
      await draftSwitch({ placement: 'docked' });
      expect(sideChat!.presentation!.readDevice().placement).toBe(savedPlacement);
    }
    expect(container.querySelector('[data-testid="side-chat-draft-docked"]')).not.toBeNull();
    expect(chip()).toBe(away);
    if (caller === 'Action') {
      await draftSwitch({ minimize: true });
      expect(container.querySelector('[data-testid="side-chat-collapsed-bar"]')).not.toBeNull();
      await draftSwitch({});
      expect(container.querySelector('[data-testid="side-chat-draft-docked"]')).not.toBeNull();
      expect(chip()).toBe(away);
      expect(draftText()).toBe(prompt);
    }
  } finally {
    try {
      await act(async () => root.unmount());
    } finally {
      restoreBrowserLocks();
      account.dispose();
      container.remove();
    }
  }
});

it('offers the agent\'s edit and its Undo on the minimized bar, and says why when it cannot undo', async () => {
  const undo = vi.fn(async (): Promise<'stale'> => 'stale');
  const enrichment = { recordRef: { kind: 'design-work', id: 'carousel' }, recordScope: scope,
    entity: { kind: 'design-work', label: 'Launch carousel' },
    agentEdit: { sessionId: 'edited', state: 'applied' as const, title: '3 layers changed', undo, redo: async () => 'done' as const } };
  function Editor() { usePublishCurrentUiContext(enrichment); return null; }
  let context: React.ContextType<typeof SideChatContext> = null;
  function Capture() { context = React.useContext(SideChatContext); return null; }
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const account = await activateStorageAccountScope(scope);
  // A minimized chat has no body to read it, so a reply that lands there is past the read position.
  const turn = (sessionId: string, state: 'working' | 'unseen' | 'read') => act(async () => {
    const now = Date.now();
    const working = state === 'working';
    const session = createSessionFixture({
      id: sessionId, serverId: scope.serverId, active: true, activeAt: now, thinking: working, thinkingAt: now,
      seq: 5, lastViewedSessionSeq: state === 'unseen' ? 1 : 5,
      latestTurnStatus: working ? 'in_progress' : 'completed', latestTurnStatusObservedAt: now,
      ...(working ? {} : { latestReadyEventSeq: 5, latestReadyEventAt: now }),
    });
    const row = buildSessionListRenderableFromSession({ ...session, viewer: createSessionOwnerViewerFixture(session) });
    storage.setState(current => ({ sessionListRowsByServerId: { ...current.sessionListRowsByServerId,
      [scope.serverId]: { ...current.sessionListRowsByServerId[scope.serverId], [sessionId]: row } } }));
  });
  const bar = (sessionId: string) => act(async () => {
    context!.presentation!.open({ serverId: scope.serverId, sessionId });
    context!.presentation!.collapse(sessionId);
  });
  try {
    await act(async () => root.render(
      <CurrentRouteLocationProvider value={{ pathname: '/', params: {} }}>
        <MainAppTabStateProvider>
          <AppPaneProvider>
            <PluginSurfaceFocusEligibilityProvider active currentUiContextActive>
              <CurrentUiContextProvider>
                <SideChatHost enabled><Capture /><Editor /></SideChatHost>
              </CurrentUiContextProvider>
            </PluginSurfaceFocusEligibilityProvider>
          </AppPaneProvider>
        </MainAppTabStateProvider>
      </CurrentRouteLocationProvider>,
    ));
    // Another chat's bar stays without it: the offer belongs to the Session that made the edit.
    await turn('other', 'unseen');
    await bar('other');
    expect(container.textContent).toContain(t('status.unread'));
    expect(container.textContent).not.toContain('3 layers changed');
    // Work in progress keeps its own line; the edit takes over when the turn ends, read or not.
    await turn('edited', 'working');
    await bar('edited');
    expect(container.textContent).toContain(t('status.working'));
    expect(container.textContent).not.toContain('3 layers changed');
    await turn('edited', 'unseen');
    expect(container.textContent).toContain('3 layers changed');
    await turn('edited', 'read');
    expect(container.textContent).toContain('3 layers changed');
    const button = container.querySelector<HTMLElement>('[data-testid="side-chat-agent-edit-undo"]');
    expect(button, 'Undo on the bar').not.toBeNull();
    await act(async () => { button!.click(); });
    expect(undo).toHaveBeenCalledOnce();
    expect(readPresentationNotice()).toMatchObject({ severity: 'warning', message: t('sideChat.agentEdit.changedSince') });
    expect(container.querySelector('[data-testid="side-chat-agent-edit-undo"]')).toBeNull();
  } finally {
    try {
      await act(async () => root.unmount());
    } finally {
      retirePresentationNotice();
      account.dispose();
      container.remove();
    }
  }
});

it('reuses the mounted draft when the same plugin asks to edit the same Work again', async () => {
  const restoreBrowserLocks = installBrowserStorageLockBoundary();
  const recordRef = { kind: 'design-work', id: 'release-design' };
  const pluginId = 'happier.design';
  const contributionLocalId = 'studio';
  let context: React.ContextType<typeof SideChatContext> = null;
  function Capture() {
    context = React.useContext(SideChatContext);
    return null;
  }
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const account = await activateStorageAccountScope(scope);
  try {
    await prepareLocalSessionDraftScope(scope);
    await act(async () => root.render(
      <CurrentRouteLocationProvider value={{ pathname: '/', params: {} }}>
        <MainAppTabStateProvider><AppPaneProvider>
          <PluginSurfaceFocusEligibilityProvider active currentUiContextActive>
            <CurrentUiContextProvider><SideChatHost enabled><Capture /></SideChatHost></CurrentUiContextProvider>
          </PluginSurfaceFocusEligibilityProvider>
        </AppPaneProvider></MainAppTabStateProvider>
      </CurrentRouteLocationProvider>,
    ));
    const handler = createPluginOpenSideChatHostApiHandler({
      sideChat: context!, accountLifetime: captureActiveServerAccountScopeLifetime()!,
      pluginId, contributionLocalId, isCurrent: () => true, readRecordRef: () => recordRef,
    });
    const open = async (prompt: string, requestId: string, revision?: number) => {
      const seed = { prompt, ...(revision === undefined ? {} : { currentUiContext: {
        navigation: { area: 'design', screen: 'work', presentation: 'screen' as const, title: `Release · revision ${revision}` },
        entity: { kind: 'design-work', label: 'Release', reference: 'release-design' }, detail: { revision }, commands: [],
      } }) };
      await act(async () => {
        expect(await handler({
          version: 1, method: 'openSideChat', payload: { kind: 'seed', seed }, requestId,
          surface: { pluginId, contributionId: contributionLocalId, surfaceId: 'design-studio',
            placement: 'appSurface', platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [] },
        })).toBeNull();
        await vi.dynamicImportSettled();
      });
    };
    const draft = () => container.querySelector<HTMLElement>('[data-testid="mock-side-chat-draft"]');
    const draftId = (): string => JSON.parse(draft()?.dataset.params ?? '{}').draftId;
    await open('Help me edit this Design work.', 'first-click');
    const firstDraft = draft();
    const firstId = draftId();
    expect(firstId).toEqual(expect.any(String));
    const composer = createNewSessionComposerDocumentOwner({ scope, ref: { kind: 'newSession', instanceId: firstId } });
    const initialDocument = composer.read().document;
    expect(initialDocument.text).toBe('Help me edit this Design work.');
    await act(async () => {
      composer.replaceDocument({ ...initialDocument, text: 'My unsent Design change.' });
    });
    await open('Help me edit this Design work.', 'second-click');
    expect(draftId()).toBe(firstId);
    expect(draft()).toBe(firstDraft);
    expect(composer.read().document.text).toBe('My unsent Design change.');
    await open('Review these selected layers.', 'different-seed');
    expect(draftId()).not.toBe(firstId);
    // Another press after the window moved on finds the unsent draft of the same design, with what was added to it.
    await open('Help me edit this Design work.', 'with-page', 14);
    const pageId = draftId();
    expect(pageId).not.toBe(firstId);
    const pageComposer = createNewSessionComposerDocumentOwner({ scope, ref: { kind: 'newSession', instanceId: pageId } });
    await act(async () => {
      pageComposer.replaceDocument({ ...pageComposer.read().document, text: 'Help me edit this Design work. Make it blue.' });
    });
    await open('Review these selected layers.', 'elsewhere');
    expect(draftId()).not.toBe(pageId);
    await open('Help me edit this Design work.', 'again', 14);
    expect(draftId()).toBe(pageId);
    // Once the composer has admitted the page it was opened from, the draft carries it as an attachment.
    const saved = readNewSessionDraftProjectionFromRepository({ scope, draftId: pageId })!.draft;
    writeNewSessionDraftToRepository({ scope, draftId: pageId, draft: { ...saved, composerAttachmentSeeds: [],
      composerAttachments: saved.composerAttachmentSeeds!.map(({ instanceId, pluginId: owner, attachmentLocalId, value }) => ({
        v: 1 as const, instanceId, attachment: { pluginId: owner, localId: attachmentLocalId }, key: value.key, value: value.value,
        presentation: { label: 'Release', typeLabel: 'Current screen' } })) } });
    await open('Review these selected layers.', 'elsewhere-again');
    await open('Help me edit this Design work.', 'admitted', 14);
    expect(draftId()).toBe(pageId);
    // The design has changed since: that draft still describes the old one.
    await open('Help me edit this Design work.', 'newer', 15);
    expect(draftId()).not.toBe(pageId);
  } finally {
    try {
      await act(async () => root.unmount());
    } finally {
      restoreBrowserLocks();
      account.dispose();
      container.remove();
    }
  }
});

it('tells what floats over the window what to keep clear of, floating, docked and minimized', async () => {
  let context: React.ContextType<typeof SideChatContext> = null;
  let rects: ReturnType<typeof useSessionCockpitComposerRects> = [];
  function Capture() { context = React.useContext(SideChatContext); return null; }
  let pageFootRoom = 0;
  function Companion() { rects = useSessionCockpitComposerRects(); pageFootRoom = useFloatingChromeClearance(); return null; }
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const account = await activateStorageAccountScope(scope);
  const press = (label: string) => act(async () => { container.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click(); });
  const box = (testID: string) => container.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
  try {
    await act(async () => root.render(
      <SessionCockpitChromeRegistryProvider>
        <CurrentRouteLocationProvider value={{ pathname: '/', params: {} }}>
          <MainAppTabStateProvider>
            <AppPaneProvider>
              <PluginSurfaceFocusEligibilityProvider active currentUiContextActive>
                <CurrentUiContextProvider><SideChatHost enabled><Capture /></SideChatHost></CurrentUiContextProvider>
              </PluginSurfaceFocusEligibilityProvider>
            </AppPaneProvider>
          </MainAppTabStateProvider>
        </CurrentRouteLocationProvider>
        <Companion />
      </SessionCockpitChromeRegistryProvider>,
    ));
    expect(rects).toEqual([]);
    await act(async () => { context!.openDraft(scope, { params: { draftId: 'seat' } }); });
    await act(async () => { await vi.dynamicImportSettled(); });
    // At the foot of the painted window.
    const frame = box('side-chat-window')!.closest<HTMLElement>('[style*="translate3d"]')!;
    const [x, y] = frame.style.transform.match(/-?[\d.]+(?=px)/g)!.map(Number);
    expect(rects).toHaveLength(1);
    expect(rects[0]).toMatchObject({ x, width: parseFloat(frame.style.width) });
    expect(rects[0]!.y + rects[0]!.height).toBe(y! + parseFloat(frame.style.height));
    expect(rects[0]!.height).toBeGreaterThanOrEqual(200);

    await press(t('sideChat.dock'));
    // The docked column ends at the window's right and bottom edges.
    expect(rects).toHaveLength(1);
    expect(rects[0]!.x + rects[0]!.width).toBe(1440);
    expect(rects[0]!.y + rects[0]!.height).toBe(940);
    expect(pageFootRoom).toBe(0);

    // Minimized, its bar in the corner stack is what must stay reachable.
    await press(t('sideChat.minimize'));
    expect(rects).toEqual([]);
    const stack = box('side-chat-bar-stack') as HTMLElement & { __reactLayoutHandler: (event: unknown) => void };
    await act(async () => { stack.__reactLayoutHandler({ nativeEvent: { layout: { x: 0, y: 0, width: 460, height: 44 } } }); });
    expect(rects).toHaveLength(1);
    expect(rects[0]).toMatchObject({ width: 460, height: 44 });
    expect(1440 - rects[0]!.x - 460).toBe(940 - rects[0]!.y - 44);
    // It lies over the page's bottom corner, so what stands at a page's or pane's foot keeps clear of it.
    expect(pageFootRoom).toBe(940 - rects[0]!.y);
    await act(async () => { stack.__reactLayoutHandler({ nativeEvent: { layout: { x: 0, y: 0, width: 0, height: 0 } } }); });
    expect(pageFootRoom).toBe(0);
  } finally {
    try { await act(async () => root.unmount()); } finally { account.dispose(); container.remove(); }
  }
});
