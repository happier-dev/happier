/** @vitest-environment jsdom */
import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit, type PluginUiTestkitHostHandlers } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { MAX_COMPOSER_ATTACHMENT_INSTANCES_V1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { SIDE_CHAT_ACTION_IDS } from '@happier-dev/protocol/actions/sideChatActionIds';
import { SessionCurrentProjectionRecordV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import {
  deriveSessionRecordAssociationKeyV1, SESSION_RECORD_HISTORY_PATH_V1, SessionRecordHistoryRequestV1Schema,
} from '@happier-dev/protocol/sessions/listing/recordHistory';
import { readHappierStructuredInputV1FromMeta } from '@happier-dev/protocol/sessions/userMessageRpc';
import { projectNativeJsonValueForTransport, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';

vi.mock('socket.io-client', async (importOriginal) =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const lifecycleSpawn = React.createContext<SessionSpawnNewActionExecutor | null>(null);

const launchAlerts = vi.hoisted(() => vi.fn());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: { alert: launchAlerts } }).module);

const launchErrors = vi.hoisted(() => [] as unknown[]);
vi.mock('@/utils/system/sentry', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/utils/system/sentry')>(),
  captureExceptionIfEnabled: (error: unknown) => { launchErrors.push(error); },
}));

const scope = vi.hoisted(() => ({ serverId: 'home', accountId: 'acct-1' }));
const viewport = vi.hoisted(() => ({ width: 1440 }));

vi.mock('react-native', async () => {
  const native = await vi.importActual<typeof import('react-native-web')>('react-native-web');
  const readDimensions = () => ({ width: viewport.width, height: 940, scale: 1, fontScale: 1 });
  return { ...native, Dimensions: { get: readDimensions, addEventListener: native.Dimensions.addEventListener.bind(native.Dimensions) },
    useWindowDimensions: readDimensions };
});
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
  const { SideChatDraft } = await vi.importActual<typeof import('./SideChatDraft')>('./SideChatDraft');
  return {
    SideChatDraft: (props: React.ComponentProps<typeof SideChatDraft>) => {
      const report = React.useContext(ReportComposerBandHeightContext);
      const spawn = React.useContext(lifecycleSpawn);
      React.useEffect(() => { report?.(200); }, [report]);
      return spawn ? <SideChatDraft {...props} />
        : <div data-testid="mock-side-chat-draft" data-params={JSON.stringify(props.params ?? {})} />;
    },
  };
});
// Keep the real embedded host and launch hook. Replace the editor controls and
// put the synthetic Machine behind the embedded host's spawn transport seam.
vi.mock('@/components/sessions/new/NewSessionScreenEntry', () => ({ NewSessionScreenEntry: LifecycleComposer }));
vi.mock('expo-router/build/react-navigation/native/index', async () =>
  (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('@/components/sessions/panes/SessionInPane', () => ({ SessionInPane: () => null }));
vi.mock('@/components/sessions/presentation/sessionComposerPresentationTargets', async importOriginal => ({
  ...await importOriginal<typeof import('@/components/sessions/presentation/sessionComposerPresentationTargets')>(),
  useSideChatBodyTakenOver: () => false,
}));
vi.mock('@/sync/store/hooks', async importOriginal => {
  return {
    ...await importOriginal<typeof import('@/sync/store/hooks')>(),
    useSessionDisplayNameSource: () => null,
  };
});
vi.mock('@/components/ui/layout/useChromeSafeAreaInsets', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/components/ui/layout/useChromeSafeAreaInsets')>(),
  useChromeSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock('./useSideChatSwitcherShortcut', () => ({ useSideChatSwitcherShortcut: () => {} }));

import type { Socket } from 'socket.io-client';
import { readSideChatRendererId } from '@/components/appShell/currentUiContext/sideChatCurrentUiRoute';
import { CurrentUiContextProvider, useOptionalCurrentUiContextReader, usePublishCurrentUiContext } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { CurrentRouteLocationProvider } from '@/components/appShell/workspace/currentRouteLocation';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { readNewSessionDraftProjectionFromRepository, writeNewSessionDraftToRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { createPluginOpenSideChatHostApiHandler } from '@/components/plugins/surfaces/pluginOpenNewSessionHostApi';
import { createExistingSessionComposerDocumentOwner } from '@/components/sessions/composer/existingSessionComposerDocumentOwner';
import { buildComposerSnapshotStructuredInputMetaOverrides } from '@/components/sessions/composer/composerScopeAdapters';
import { createNewSessionComposerDocumentOwner } from '@/components/sessions/composer/newSessionComposerDocumentOwner';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { readPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { createPlainSessionByIdResponseFixture, createSessionFixture, createSessionOwnerViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installBrowserStorageLockBoundary } from '@/dev/testkit/harness/browserStorageLockBoundary';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { storage } from '@/sync/domains/state/storage';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSideChatDeviceState } from '@/sync/domains/session/sideChatDeviceState';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { t } from '@/text';
import { sync } from '@/sync/sync';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { setFocusedSessionId } from '@/sync/domains/session/sessionSurfaceVisibility';
import {
  configureSessionDraftRepository, deleteSessionDraft, flushSessionDraft, flushSessionDraftLocally,
  prepareLocalSessionDraftScope, resetSessionDraftRepositoryForTests, writeSessionDraftLocalSupplement,
} from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import {
  canonicalSessionDraftAddressV2, SESSION_DRAFT_V2_ROUTE_LIST, SESSION_DRAFT_V2_ROUTE_MUTATE, SESSION_DRAFT_V2_ROUTE_READ,
  SessionDraftMutateRequestV2Schema, SessionDraftReadRequestV2Schema, type SessionDraftRecordV2,
} from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { SESSION_DRAFT_ROUTE_MUTATE } from '@happier-dev/protocol/drafts/sessionDrafts';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { restoreServerAccountForTest, configureConnectedServerSocketBoundary, deliverServerSocketUpdate } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createNewSessionPromptStore } from '@/components/sessions/new/hooks/screenModel/newSessionPromptStore';
import { useCreateNewSession } from '@/components/sessions/new/hooks/useCreateNewSession';
import { NewSessionEmbeddedHostProvider, useNewSessionEmbeddedHost, useNewSessionHostNavigation } from '@/components/sessions/new/navigation/newSessionHost';
import { resolveSavedSecretReference } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import type { SessionSpawnNewActionExecutor } from '@/sync/ops/actions/sessionSpawnNewAction';
import { useFloatingChromeClearance } from '@/components/ui/layout/useFloatingChromeClearance';
import { SessionCockpitChromeRegistryProvider, useSessionCockpitComposerRects } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { SideChatHost } from './SideChatHost';
import { SideChatContext, useSideChatRecordSession } from './SideChatProvider';
import { createUiClientActionReverseHandler } from '@/sync/ops/actions/clientActionReverseDispatch';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { registerSessionRealtimeTranscriptConsumer } from '@/sync/runtime/sessionRealtimeTranscriptConsumers';
import { openSideChatFromUi } from './openSideChatFromUi';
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
  verifyPhoneBack = false,
): Promise<Record<string, unknown>> {
  storage.setState({ sessions: { viewed, private: privateFolder }, machines: { 'machine-1': machine } });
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
  const showScreen = (address: SessionAddress | null) => act(async () => {
    const location = address
      ? { pathname: `/session/${address.sessionId}`, params: { id: address.sessionId } }
      : { pathname: '/', params: {} };
    setFocusedSessionId(address?.sessionId ?? null, address?.serverId);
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
  try {
    if (verifyPhoneBack) viewport.width = 390;
    await showScreen(onScreen);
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
    if (verifyPhoneBack) {
      const sheet = draft!.closest<HTMLElement>('[data-testid="side-chat-sheet"]');
      expect(sheet, 'the phone Side Chat sheet').not.toBeNull();
      expect(getComputedStyle(sheet!).display).not.toBe('none');
      await showScreen(null);
      expect(readCurrentSessionAddress?.()).toBeNull();
      expect(getComputedStyle(sheet!).display).toBe('none');
      await showScreen(onScreen);
      expect(sheet!.querySelector('[data-testid="mock-side-chat-draft"]') === draft).toBe(true);
      expect(getComputedStyle(sheet!).display).not.toBe('none');
    }
    return JSON.parse(draft!.dataset.params!);
  } finally {
    try {
      await act(async () => root.unmount());
    } finally {
      account.dispose();
      container.remove();
      viewport.width = 1440;
    }
  }
}

it('withdraws the Session’s phone Side Chat on Back to Home and restores the same draft on return', async () => {
  await openSideChat('New Chat', { serverId: 'home', sessionId: 'viewed' }, undefined, true);
});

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
          <CurrentUiContextProvider><SideChatHost enabled><Capture /><SideChatTitleStripLauncherSlot /></SideChatHost></CurrentUiContextProvider>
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
          executeAction: ({ action }): JsonValue => {
            const id = typeof action === 'string' ? action : action.localId;
            if (id === 'connectedServices.accounts.list') return {
              accounts: [{ account: { ref: linkedAccount, displayName: 'Alice', status: 'connected' } }],
            };
            if (id === 'scheduled-list') return { items: rows, nextCursor: null };
            return null;
          },
          openSideChat: async ({ request }) => {
            const refusal = await opens({
              version: 1, method: 'openSideChat', payload: projectNativeJsonValueForTransport(request), requestId: 'draft-from-campaign',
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
      expect(opens).toHaveBeenLastCalledWith(expect.objectContaining({ payload: { kind: 'seed', record: null, seed: expect.objectContaining({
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
      await draftSwitch({ placement: 'floating' });
      expect(container.querySelector('[data-testid="side-chat-collapsed-bar"]')).not.toBeNull();
      await draftSwitch({});
      expect(container.querySelector('[data-testid="side-chat-draft-docked"]')).toBeNull();
      expect(chip()).toBe(away);
      expect(draftText()).toBe(prompt);
      expect(sideChat!.presentation!.readDevice().placement).toBe(savedPlacement);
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
  const otherHome = { ...scope, serverId: 'other-home' };
  let otherAccount: Awaited<ReturnType<typeof activateStorageAccountScope>> | undefined;
  try {
    await prepareLocalSessionDraftScope(scope);
    await act(async () => root.render(
      <CurrentRouteLocationProvider value={{ pathname: '/', params: {} }}>
        <MainAppTabStateProvider><AppPaneProvider>
          <PluginSurfaceFocusEligibilityProvider active currentUiContextActive>
            <CurrentUiContextProvider><SideChatHost enabled><Capture /><SideChatTitleStripLauncherSlot /></SideChatHost></CurrentUiContextProvider>
          </PluginSurfaceFocusEligibilityProvider>
        </AppPaneProvider></MainAppTabStateProvider>
      </CurrentRouteLocationProvider>,
    ));
    const readHandler = () => createPluginOpenSideChatHostApiHandler({
      sideChat: context!, accountLifetime: captureActiveServerAccountScopeLifetime()!,
      pluginId, contributionLocalId, isCurrent: () => true, readRecordRef: () => recordRef,
    });
    const open = async (prompt: string, requestId: string, revision?: number, record = recordRef) => {
      const seed = { prompt, ...(revision === undefined ? {} : { currentUiContext: {
        navigation: { area: 'design', screen: 'work', presentation: 'screen' as const, title: `Release · revision ${revision}` },
        entity: { kind: 'design-work', label: 'Release', reference: 'release-design' }, detail: { revision }, commands: [],
      } }) };
      await act(async () => {
        expect(await readHandler()({
          version: 1, method: 'openSideChat', payload: { kind: 'seed', seed, record }, requestId,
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
    const anotherRecord = { ...recordRef, id: 'another-design' };
    await open('Help me edit this Design work.', 'another-record', 14, anotherRecord);
    expect(draftId()).not.toBe(pageId);
    const otherComposer = createNewSessionComposerDocumentOwner({ scope, ref: { kind: 'newSession', instanceId: draftId() } });
    expect(otherComposer.read().document.text).toBe('Help me edit this Design work.');
    await open('Help me edit this Design work.', 'again', 14);
    expect(draftId()).toBe(pageId);
    expect(pageComposer.read().document.text).toBe('Help me edit this Design work. Make it blue.');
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

    await act(async () => {
      otherAccount = await activateStorageAccountScope(otherHome);
      await prepareLocalSessionDraftScope(otherHome);
    });
    await open('Help me edit this Design work.', 'another-home', 14);
    expect(draftId()).not.toBe(pageId);
    const homeComposer = createNewSessionComposerDocumentOwner({ scope: otherHome, ref: { kind: 'newSession', instanceId: draftId() } });
    expect(homeComposer.read().document.text).toBe('Help me edit this Design work.');
    await act(async () => { otherAccount?.dispose(); });
    await open('Help me edit this Design work.', 'back-home', 14);
    expect(draftId()).toBe(pageId);
    expect(pageComposer.read().document.text).toBe('Help me edit this Design work. Make it blue.');
  } finally {
    try {
      await act(async () => root.unmount());
    } finally {
      restoreBrowserLocks();
      otherAccount?.dispose();
      account.dispose();
      container.remove();
    }
  }
});

function LifecycleComposer({ inputPlaceholder }: { inputPlaceholder?: string }) {
  const host = useNewSessionEmbeddedHost()!;
  const spawn = React.useContext(lifecycleSpawn)!;
  return <NewSessionEmbeddedHostProvider host={{ ...host, executeSpawnAction: spawn }}>
    <span data-testid="lifecycle-placeholder">{inputPlaceholder}</span>
    <LifecycleSendControls draftScope={{ serverId: host.params.draftServerId as string, accountId: host.params.draftAccountId as string }}
      draftId={host.params.draftId as string} />
  </NewSessionEmbeddedHostProvider>;
}

function LifecycleSendControls({ draftScope, draftId }: {
  draftScope: typeof scope; draftId: string;
}) {
  const { router } = useNewSessionHostNavigation();
  const address = { kind: 'newSession' as const, draftId };
  const draft = readNewSessionDraftProjectionFromRepository({ scope: draftScope, draftId })?.draft;
  const [promptStore] = React.useState(() => createNewSessionPromptStore(draft?.input ?? ''));
  const [creating, setIsCreating] = React.useState(false);
  const { handleCreateSession, startFailureLine } = useCreateNewSession({
    draftId, draftScope, launchUserAttemptId: draft?.launchUserAttemptId,
    onLaunchUserAttemptIdChange: launchUserAttemptId => writeSessionDraftLocalSupplement({
      scope: draftScope, address, patch: { launchUserAttemptId },
    }),
    launchIntentSignature: draftId, router,
    selectedMachineId: machine.id, selectedMachine: machine, selectedPath: '/Users/tester/project',
    targetServerId: draftScope.serverId, allowedTargetServerIds: [draftScope.serverId],
    setIsCreating, setIsResumeSupportChecking: () => {}, selectedProfileId: null, profileMap: new Map(),
    agentType: 'codex', staticAgentId: 'codex', permissionMode: 'default', modelMode: 'default', promptStore,
    resumeSessionId: '', agentNewSessionOptions: null,
    machineEnvPresence: { isPreviewEnvSupported: false, isLoading: false, meta: {}, refreshedAt: null, refresh: () => {} },
    secretBindingsByProfileId: {}, selectedSecretIdByProfileIdByEnvVarName: {},
    resolveSavedSecretReference: ref => resolveSavedSecretReference(draftScope, [], ref),
    sessionOnlySecretValueByProfileIdByEnvVarName: {}, selectedMachineCapabilities: {},
  });
  return <button type="button" data-testid="lifecycle-send" data-draft-id={draftId} disabled={creating}
    onClick={() => {
      promptStore.setPrompt(createNewSessionComposerDocumentOwner({ scope: draftScope,
        ref: { kind: 'newSession', instanceId: draftId } }).read().document.text);
      void handleCreateSession();
    }}>{startFailureLine ? JSON.stringify(startFailureLine) : creating ? 'Starting' : 'Send'}</button>;
}

const lifecycleRecord = { kind: 'design-work', id: 'release-design' };
const lifecycleSeed = {
  prompt: 'Help me edit this Design work.',
  currentUiContext: {
    navigation: { area: 'design', screen: 'work', presentation: 'screen' as const, title: 'Release · revision 14' },
    entity: { kind: 'design-work', label: 'Release', reference: 'release-design' }, detail: { revision: 14 }, commands: [],
  },
};
const editedLifecyclePrompt = 'My actual instructions for the first Session.';

async function withSeedLifecycle(
  accountId: string,
  synced: boolean,
  test: (harness: Awaited<ReturnType<typeof mountSeedLifecycle>>) => Promise<void>,
  showWorkflowEditor = false,
) {
  const harness = await mountSeedLifecycle(accountId, synced, showWorkflowEditor);
  try { await test(harness); } finally { await harness.dispose(); }
}

const otherWorkflow = { kind: 'workflow', id: 'release-workflow-after-update' };
const initialWorkflow = { kind: 'workflow', id: '00000000-0000-4000-8000-000000000005' };
const ambientSocialPost = { kind: 'happier.social/scheduled-post', id: 'ambient-post' };

async function mountSeedLifecycle(accountId: string, synced: boolean, showWorkflowEditor: boolean) {
  const homes = createHomeGovernanceHarness();
  installHomeGovernanceBoundaries(homes);
  const serverUrl = `https://${accountId}.test`;
  const serverId = await homes.addHome({ name: 'Design Home', serverUrl, accountId, currentAccount: true });
  homes.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
  homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {} }, version: 1 } });
  const features = createRootLayoutFeaturesResponse({ features: { sessions: { drafts: { enabled: synced } } } });
  let workflowEditor: React.ReactElement | null = null;
  let onWorkflowRoute = showWorkflowEditor;
  if (showWorkflowEditor) {
    const [{ WorkflowEditorHostScreen }, { createWorkflowDefinitionFixture },
      { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent }, { WorkflowDefinitionArtifactHeaderV1Schema },
      { tryWriteServerEnabledBitInPlace }] = await Promise.all([
      import('@/components/workflows/screens/WorkflowEditorHostScreen'),
      import('@/dev/testkit/fixtures/workflowRunFixtures'),
      import('@happier-dev/protocol/storage/artifactStoredContent'), import('@happier-dev/protocol/workflows/workflowDefinitionV1'),
      import('@happier-dev/protocol/features/serverEnabledBit'),
    ]);
    if (!tryWriteServerEnabledBitInPlace(features, 'workflows', true)) throw new Error('Undeclared Workflow feature');
    const definitionId = initialWorkflow.id;
    homes.artifacts(serverId).replaceStoredRow({
      id: definitionId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
      header: encodePlainArtifactStoredContent(WorkflowDefinitionArtifactHeaderV1Schema.parse({
        kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
        metadata: { title: 'Release checklist' }, previewSteps: [],
      })),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify({
        kind: 'workflow-definition.v1', definition: createWorkflowDefinitionFixture({ defaults: {
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        } }),
      }) }),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1,
      seq: 1, createdAt: 1, updatedAt: 1,
    });
    workflowEditor = <WorkflowEditorHostScreen source={{ kind: 'saved', definitionId }} />;
  }
  homes.answer(serverId, '/v1/features', { body: features });
  homes.answer(serverId, '/v1/features/authenticated', { body: features });
  const remoteRecords = new Map<string, SessionDraftRecordV2>();
  homes.answer(serverId, `POST ${SESSION_DRAFT_V2_ROUTE_READ}`, { select: input => {
    const { address } = SessionDraftReadRequestV2Schema.parse(input);
    const record = remoteRecords.get(canonicalSessionDraftAddressV2(address));
    return { body: record ? { status: record.content ? 'present' : 'deleted', record } : { status: 'absent' } };
  } });
  homes.answer(serverId, `POST ${SESSION_DRAFT_V2_ROUTE_LIST}`, {
    select: () => ({ body: { items: [...remoteRecords.values()].filter(record => record.content !== null) } }),
  });
  for (const route of [SESSION_DRAFT_V2_ROUTE_MUTATE, SESSION_DRAFT_ROUTE_MUTATE]) {
    homes.answer(serverId, `POST ${route}`, { select: input => {
      const { address, expectedRevision, content } = SessionDraftMutateRequestV2Schema.parse(input);
      const key = canonicalSessionDraftAddressV2(address);
      const current = remoteRecords.get(key);
      if ((current?.revision ?? 'absent') !== expectedRevision) {
        return { body: { status: 'conflict', current: current ?? { status: 'absent' } } };
      }
      const record = { address, content, revision: (current?.revision ?? 0) + 1,
        createdAt: current?.createdAt ?? 1, updatedAt: (current?.updatedAt ?? 0) + 1 };
      remoteRecords.set(key, record);
      return { body: { status: 'updated', record } };
    } });
  }
  const syncBridge = await loadSyncSingletonForTests();
  const syncSockets: Socket[] = [];
  let nextRendererId: string | undefined;
  const account = await restoreServerAccountForTest({ serverUrl, accountId, request: homes.request,
    configureSocket: socket => {
      configureConnectedServerSocketBoundary(socket);
      const auth = socket.auth;
      if (typeof auth !== 'object' || auth.clientType !== 'user-scoped' || auth.clientPurpose !== 'sync') return;
      syncSockets.push(socket);
      socket.id = nextRendererId ?? `original-side-chat-window-${syncSockets.length}`;
    },
    credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) } });
  const reconnectRenderer = (id: string) => {
    nextRendererId = id;
    const socket = syncSockets.find(candidate => candidate.id === readSideChatRendererId());
    if (!socket) throw new Error('Missing current sync socket');
    socket.connected = false;
    delete socket.id;
    for (const listener of socket.listeners('disconnect')) listener('transport close');
    socket.id = id;
    socket.connect();
  };
  installHomeGovernanceBoundaries(homes);
  const draftScope = captureActiveServerAccountScopeLifetime()!.scope;
  expect(draftScope).toEqual({ serverId, accountId });
  let context: React.ContextType<typeof SideChatContext> = null;
  let initialWorkflowSession: SessionAddress | null = null;
  let otherWorkflowSession: SessionAddress | null = null;
  let currentUiReader: ReturnType<typeof useOptionalCurrentUiContextReader>;
  let setSocialRecord: React.Dispatch<React.SetStateAction<typeof lifecycleRecord | null>>;
  let setRecordLabel: React.Dispatch<React.SetStateAction<string | undefined>>;
  function Capture() {
    context = React.useContext(SideChatContext);
    currentUiReader = useOptionalCurrentUiContextReader();
    const [socialRecord, setRecord] = React.useState<typeof lifecycleRecord | null>(
      accountId === 'social-review-history' ? ambientSocialPost : null,
    );
    const [label, setLabel] = React.useState<string>();
    setSocialRecord = setRecord;
    setRecordLabel = setLabel;
    initialWorkflowSession = useSideChatRecordSession(context, initialWorkflow);
    otherWorkflowSession = useSideChatRecordSession(context, otherWorkflow);
    usePublishCurrentUiContext(React.useMemo(() => socialRecord
      ? { recordScope: draftScope, recordRef: socialRecord, ...(label ? { entity: { kind: 'design' as const, label } } : {}) }
      : { recordScope: draftScope, recordRef: otherWorkflow, entity: { kind: 'workflow', label: 'Updated workflow' } }, [socialRecord, label]));
    return null;
  }
  const container = document.body.appendChild(document.createElement('div'));
  let root = createRoot(container);
  const heldStart = createDeferred<Awaited<ReturnType<SessionSpawnNewActionExecutor>> | undefined>();
  const submitted: {
    text: string | undefined;
    sessionId: string;
    creationKey: string;
    route: Parameters<SessionSpawnNewActionExecutor>[0]['sideChatUiRouteV1'];
  }[] = [];
  const createdByKey = new Map<string, string>();
  const spawn: SessionSpawnNewActionExecutor = async input => {
    const previous = createdByKey.get(input.creationKey);
    const sessionId = previous ?? `created-from-${accountId}-${submitted.length + 1}`;
    submitted.push({ text: input.initialInput?.text, sessionId, creationKey: input.creationKey, route: input.sideChatUiRouteV1 });
    if (submitted.length === 1) {
      const response = await heldStart.promise;
      if (response) return response;
    }
    if (!previous) {
      createdByKey.set(input.creationKey, sessionId);
      registerSession(createSessionFixture({ id: sessionId, serverId, metadata: {
        path: '/Users/tester/project', host: 'runner', sideChatUiRouteV1: input.sideChatUiRouteV1,
      } }));
    }
    return { ok: true, result: { type: 'success', disposition: previous ? 'rejoined' : 'created', sessionId,
      executionTarget: input.executionTarget, organizationPlacement: { folderId: null, tagIds: [] },
      initialInput: { status: 'accepted', localId: `input-${sessionId}` } } };
  };
  const render = async () => {
    await prepareLocalSessionDraftScope(draftScope);
    await act(async () => root.render(
      <lifecycleSpawn.Provider value={spawn}>
        <CurrentRouteLocationProvider value={accountId === 'workflow-pin-update'
          ? { pathname: '/workflows/' + otherWorkflow.id, params: { id: otherWorkflow.id } }
          : { pathname: onWorkflowRoute ? '/workflows/' + initialWorkflow.id : '/', params: {} }}>
          <MainAppTabStateProvider><AppPaneProvider>
            <PluginSurfaceFocusEligibilityProvider active currentUiContextActive>
              <CurrentUiContextProvider><SideChatHost enabled><Capture /><SideChatTitleStripLauncherSlot />
                {onWorkflowRoute && workflowEditor}
              </SideChatHost></CurrentUiContextProvider>
            </PluginSurfaceFocusEligibilityProvider>
          </AppPaneProvider></MainAppTabStateProvider>
        </CurrentRouteLocationProvider>
      </lifecycleSpawn.Provider>,
    ));
  };
  const editor = () => container.querySelector<HTMLButtonElement>('[data-testid="lifecycle-send"]');
  const open = async (seed = lifecycleSeed, record = lifecycleRecord) => {
    const pluginId = 'happier.design';
    const contributionLocalId = 'studio';
    await act(async () => {
      expect(await createPluginOpenSideChatHostApiHandler({
        sideChat: context!, accountLifetime: captureActiveServerAccountScopeLifetime()!,
        pluginId, contributionLocalId, isCurrent: () => true, readRecordRef: () => record,
      })({ version: 1, method: 'openSideChat', payload: { kind: 'seed', seed, record },
        requestId: 'release-design-14',
        surface: { pluginId, contributionId: contributionLocalId, surfaceId: 'design-studio',
          placement: 'appSurface', platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [] },
      })).toBeNull();
      await vi.dynamicImportSettled();
    });
    await vi.waitFor(() => expect(editor()).toBeTruthy());
  };
  const draftId = () => editor()!.dataset.draftId!;
  const draft = (id = draftId()) => readNewSessionDraftProjectionFromRepository({ scope: draftScope, draftId: id })?.draft;
  const draftTarget = (id: string) => ({ scope: draftScope, address: { kind: 'newSession' as const, draftId: id } });
  const edit = async (text: string) => {
    const owner = createNewSessionComposerDocumentOwner({ scope: draftScope, ref: { kind: 'newSession', instanceId: draftId() } });
    await act(async () => owner.replaceDocument({ ...owner.read().document, text }));
    expect(await flushSessionDraft(draftTarget(draftId()))).toMatchObject({ status: synced ? 'clean' : 'local-only' });
  };
  const send = async () => {
    launchAlerts.mockClear();
    launchErrors.length = 0;
    await act(async () => { editor()!.click(); });
    expect(launchErrors.map(error => error instanceof Error ? error.stack : String(error))).toEqual([]);
    expect(launchAlerts.mock.calls).toEqual([]);
  };
  const waitForSession = (index: number) => vi.waitFor(() => {
    const id = submitted[index]?.sessionId;
    expect(launchErrors.map(error => error instanceof Error ? error.stack : String(error))).toEqual([]);
    expect(id).toBeTruthy();
    expect(storage.getState().sessions[id!]?.id).toBe(id);
    expect(editor(), 'the consumed editor hands off to the Session').toBeNull();
    return id!;
  });
  const expectFresh = () => {
    expect(draft()?.input).toBe(lifecycleSeed.prompt);
    expect(draft()?.launchUserAttemptId ?? null).toBeNull();
    expect(editor()?.disabled).toBe(false);
  };
  const dispose = async () => {
    heldStart.resolve(undefined);
    try { await act(async () => root.unmount()); } finally {
      configureSessionDraftRepository({ syncEnabled: false });
      resetSessionDraftRepositoryForTests();
      await account.dispose();
      await homes.reset();
      syncBridge.dispose();
      container.remove();
    }
  };
  const registeredSessions: Record<string, ReturnType<typeof createSessionFixture>> = {};
  const sessionHttp = createSessionMetadataHttpBoundary(() => registeredSessions);
  const registerSession = (session: ReturnType<typeof createSessionFixture>) => {
    registeredSessions[session.id] = session;
    const endpoint = `/v2/sessions/${session.id}`;
    for (const method of ['GET', 'PATCH'] as const) {
      homes.answer(serverId, `${method} ${endpoint}`, { select: async input => {
        if (method === 'GET' && session.access?.level !== 'owner' && session.access) {
          return { body: createPlainSessionByIdResponseFixture(session) };
        }
        const response = sessionHttp.handle(new URL(endpoint, serverUrl), {
          method, ...(method === 'PATCH' ? { body: JSON.stringify(input) } : {}),
        })!;
        return { status: response.status, body: await response.json() };
      } });
    }
    homes.answer(serverId, `GET /v1/sessions/${session.id}/messages`, { body: { messages: [], hasMore: false } });
    return { sessionId: session.id, serverId };
  };
  let recordHistoryResponseHold: Promise<void> | undefined;
  homes.answer(serverId, `POST ${SESSION_RECORD_HISTORY_PATH_V1}`, { select: async input => {
    if (recordHistoryResponseHold) await recordHistoryResponseHold;
    const { associationKey } = SessionRecordHistoryRequestV1Schema.parse(input);
    return { body: { sessions: submitted.flatMap(({ sessionId, route }) =>
      route?.recordPin && deriveSessionRecordAssociationKeyV1({ accountId, record: route.recordPin }) === associationKey
        ? [{ sessionId, createdAt: 1 }] : []), nextCursor: null } };
  } });
  const socialPlugin = { pluginId: 'happier.social', contributionId: 'social-posts-native', surfaceId: 'social-posts',
    placement: 'appSurface' as const, platform: 'web' as const, channel: 'internal' as const, resourceScope: [], diagnostics: [] };
  let socialDraftRecord: typeof ambientSocialPost | undefined;
  const openSocialSideChat: NonNullable<PluginUiTestkitHostHandlers['openSideChat']> = async ({ request }) => {
    const refusal = await createPluginOpenSideChatHostApiHandler({
      pluginId: socialPlugin.pluginId, contributionLocalId: socialPlugin.contributionId,
      accountLifetime: captureActiveServerAccountScopeLifetime()!, isCurrent: () => true,
      sideChat: { ...context!, openDraft: (scope, draft) => {
        socialDraftRecord = draft.recordRef;
        return context!.openDraft(scope, draft);
      } }, readRecordRef: () => currentUiReader?.readCurrentRecordRef?.(draftScope) ?? undefined,
    })({ version: 1, method: 'openSideChat', payload: projectNativeJsonValueForTransport(request),
      requestId: 'draft-from-scheduled-post', surface: socialPlugin });
    expect(refusal).toBeNull();
  };
  const openExistingFromPlugin = (target: SessionAddress, record: typeof lifecycleRecord, inherited: boolean | 'without record' = false) =>
    createPluginOpenSideChatHostApiHandler({
      pluginId: 'happier.design', contributionLocalId: 'studio', sideChat: context!,
      accountLifetime: captureActiveServerAccountScopeLifetime()!, isCurrent: () => true, readRecordRef: () => record,
    })({ version: 1, method: 'openSideChat', payload: { kind: 'existing', ...target, ...(inherited === true ? {} : { record: inherited === 'without record' ? null : record }) }, requestId: 'reopen-design-chat',
      surface: { pluginId: 'happier.design', contributionId: 'studio', surfaceId: 'design-studio',
        placement: 'appSurface', platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [] } });
  const existingAction = (target: SessionAddress, record?: typeof lifecycleRecord) => invokeSideChatAction(
    SIDE_CHAT_ACTION_IDS.open, { target, ...(record ? { record } : {}) },
    { surface: 'ui', serverId, expectedAccountId: accountId },
  );
  const execute = createFrontDoorActionExecute();
  const openFromSession = (target: SessionAddress, record?: typeof lifecycleRecord) =>
    openSideChatFromUi(execute, target, { expectedAccountId: accountId }, record);
  const pushSession = async (changed: ReturnType<typeof createSessionFixture>) => {
    registeredSessions[changed.id] = changed;
    const session = SessionCurrentProjectionRecordV1Schema.parse(createPlainSessionByIdResponseFixture(changed).session);
    const { ownerMetadata } = session;
    if (!ownerMetadata) throw new Error('Expected owner metadata for the pushed Session');
    sessionHttp.replaceSession(changed.id, session);
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    await act(async () => sync.consumeSessionRealtimeUpdateForHome({
      serverId, credentials: account.credentials, encryption: null, isCurrent: () => lifetime.isCurrent(),
      update: { id: 'record-pin-changed', seq: 2, createdAt: 2,
        body: { t: 'update-session', id: changed.id, metadataLayoutVersion: 1, archivedAt: session.archivedAt,
          metadata: { version: session.metadataVersion, value: session.metadata },
          ownerMetadata: { value: ownerMetadata } } },
    }));
  };
  const deleteSession = async (sessionId: string) => {
    delete registeredSessions[sessionId];
    sessionHttp.replaceSession(sessionId);
    const socket = syncSockets.find(candidate => candidate.id === readSideChatRendererId());
    if (!socket) throw new Error('Missing current sync socket');
    await act(async () => deliverServerSocketUpdate(socket, {
      id: 'session-deleted', seq: 3, createdAt: 3, body: { t: 'delete-session', sid: sessionId },
    }));
  };
  const editWithAgent = () => container.querySelector<HTMLElement>('[data-testid="workflow-editor-edit-with-agent"]');
  const pressWorkflowEdit = async () => {
    await vi.waitFor(() => expect(editWithAgent()).toBeTruthy(), { timeout: 5000 });
    await act(async () => {
      editWithAgent()!.click();
      await vi.dynamicImportSettled();
    });
  };
  try { await render(); } catch (error) { await dispose(); throw error; }
  return { open, editor, draftId, draft, draftTarget, edit, send, heldStart, submitted, waitForSession, reconnectRenderer,
    scope: draftScope, registerSession, existingAction, openFromSession, pushSession, deleteSession, container, openSocialSideChat, openExistingFromPlugin,
    editWithAgent, pressWorkflowEdit,
    async setWorkflowRoute(isWorkflow: boolean) { onWorkflowRoute = isWorkflow; await render(); },
    sideChats: () => context?.presentation?.read() ?? [],
    readSocialDraftRecord: () => socialDraftRecord,
    closeDraft: () => act(async () => {
      container.querySelector<HTMLElement>(`[data-testid="side-chat-window-header"] [aria-label="${t('common.close')}"]`)!.click();
    }),
    closeSideChat: (id: string) => act(async () => { context?.presentation?.close(id); }),
    collapseSession: (id: string) => act(async () => { context?.presentation?.collapse(id); }),
    publishSocialRecord: (record: typeof lifecycleRecord | null, label?: string) => { setSocialRecord(record); setRecordLabel(label); },
    readCurrentRecord: () => currentUiReader?.readCurrentRecordRef?.(draftScope),
    readHistoryRequests: () => homes.requests.filter(({ path }) => path === SESSION_RECORD_HISTORY_PATH_V1).map(({ input }) => input),
    holdRecordHistory: (until: Promise<void>) => { recordHistoryResponseHold = until; },
    selectedWorkflows: () => [initialWorkflowSession?.sessionId ?? null, otherWorkflowSession?.sessionId ?? null],
    expectFresh, remoteRecord: (id: string) => remoteRecords.get(canonicalSessionDraftAddressV2(draftTarget(id).address)),
    remoteSessionDraft: (sessionId: string) => remoteRecords.get(canonicalSessionDraftAddressV2({ kind: 'session', sessionId })),
    dispose, reload: async () => {
      if (editor()) await flushSessionDraftLocally(draftTarget(draftId()));
      await act(async () => root.unmount());
      resetSessionDraftRepositoryForTests();
      root = createRoot(container);
      await render();
    } };
}

describe.each(['accepted', 'refused'] as const)('Workflow Side Chat with first Send %s', outcome => {
  let h: Awaited<ReturnType<typeof mountSeedLifecycle>>;
  beforeEach(async ({ onTestFinished }) => {
    h = await mountSeedLifecycle(`workflow-repeat-edit-${outcome}`, false, true);
    onTestFinished(() => h.dispose());
  });

  it('reopens the existing Side Chat while its first Send starts', async () => {
    await h.pressWorkflowEdit();
    await vi.waitFor(() => expect(h.editor()).toBeTruthy());
    await h.edit(editedLifecyclePrompt);
    await h.send();
    await vi.waitFor(() => expect(h.submitted).toMatchObject([{ text: editedLifecyclePrompt }]));
    const waitingEditor = h.editor();
    const waitingDraftId = h.draftId();
    expect(waitingEditor?.disabled).toBe(true);

    await h.pressWorkflowEdit();

    expect(h.editor(), 'the same waiting editor is brought forward').toBe(waitingEditor);
    expect(h.draft(waitingDraftId)?.input).toBe(editedLifecyclePrompt);
    expect(h.editor()?.disabled).toBe(true);
    expect(h.submitted).toHaveLength(1);
    if (outcome === 'refused') {
      await act(async () => h.heldStart.resolve({ ok: true, result: { type: 'error', code: 'machine_offline', retryable: true } }));
      await vi.waitFor(() => expect(h.editor()?.disabled).toBe(false));
      await h.pressWorkflowEdit();
      expect(h.editor()).toBe(waitingEditor);
      expect(h.draft(waitingDraftId)?.input).toBe(editedLifecyclePrompt);
      await h.send();
      await vi.waitFor(() => expect(h.submitted[1]?.text).toBe(editedLifecyclePrompt));
    } else {
      await act(async () => h.heldStart.resolve(undefined));
    }
    const sessionId = await h.waitForSession(outcome === 'accepted' ? 0 : 1);
    await vi.waitFor(() => expect(h.selectedWorkflows()).toEqual([sessionId, null]));
  }, 30_000);
});

it.each([false, true])('edits a Workflow again after Send, route return, and reload (sync enabled: %s)', async synced => {
  await withSeedLifecycle(`workflow-sent-reopen-${synced}`, synced, async h => {
    await h.pressWorkflowEdit();
    await vi.waitFor(() => expect(h.editor()).toBeTruthy());
    const firstDraftId = h.draftId();
    const seedPrompt = h.draft()?.input;
    expect(seedPrompt).toBeTruthy();
    await h.edit(editedLifecyclePrompt);
    await h.send();
    await vi.waitFor(() => expect(h.submitted[0]?.text).toBe(editedLifecyclePrompt));
    await act(async () => h.heldStart.resolve(undefined));
    const firstSessionId = await h.waitForSession(0);
    expect(h.draft(firstDraftId)?.input ?? '').toBe('');
    if (synced) expect(h.remoteRecord(firstDraftId)?.content).toBeNull();

    await h.collapseSession(firstSessionId);
    expect(h.sideChats()).toMatchObject([{ address: { sessionId: firstSessionId }, collapsed: true }]);
    await h.pressWorkflowEdit();
    await vi.waitFor(() => expect(h.sideChats()).toMatchObject([{ address: { sessionId: firstSessionId }, collapsed: false }]));
    expect(h.selectedWorkflows()[0]).toBe(firstSessionId);
    expect(h.editor()).toBeNull();
    expect(h.submitted).toHaveLength(1);

    await h.setWorkflowRoute(false);
    expect(h.editWithAgent()).toBeNull();
    await h.collapseSession(firstSessionId);
    await h.setWorkflowRoute(true);
    await h.pressWorkflowEdit();
    await vi.waitFor(() => expect(h.sideChats()).toMatchObject([{ address: { sessionId: firstSessionId }, collapsed: false }]));
    expect(h.selectedWorkflows()[0]).toBe(firstSessionId);
    expect(h.editor()).toBeNull();
    expect(h.submitted).toHaveLength(1);

    await h.reload();
    expect(h.sideChats()).toEqual([]);
    await h.pressWorkflowEdit();
    await vi.waitFor(() => expect(h.editor()?.disabled).toBe(false));
    expect(h.draft()?.input).toBe(seedPrompt);
    expect(h.draft()?.launchUserAttemptId ?? null).toBeNull();
    await h.send();
    const secondSessionId = await h.waitForSession(1);
    expect(secondSessionId).not.toBe(firstSessionId);
    expect(h.submitted[1]).toMatchObject({ text: seedPrompt!.trim(), route: { recordPin: initialWorkflow } });
    expect(h.submitted[1]?.creationKey).not.toBe(h.submitted[0]?.creationKey);
    expect(h.selectedWorkflows()[0]).toBe(secondSessionId);
  }, true);
}, 30_000);

it('starts a new authoring chat when another renderer repins the closed Workflow chat', async () => {
  await withSeedLifecycle('workflow-closed-chat-repinned', false, async h => {
    await h.pressWorkflowEdit();
    await vi.waitFor(() => expect(h.editor()).toBeTruthy());
    await h.send();
    await vi.waitFor(() => expect(h.submitted[0]).toBeDefined());
    await act(async () => h.heldStart.resolve(undefined));
    const sessionId = await h.waitForSession(0);
    const original = storage.getState().sessions[sessionId]!;
    expect(readSessionOwnerMetadataView(original)?.sideChatUiRouteV1?.recordPin).toEqual(initialWorkflow);
    await h.closeSideChat(sessionId);
    expect(h.sideChats()).toEqual([]);

    const release = registerSessionRealtimeTranscriptConsumer(sessionId, h.scope.serverId);
    try {
      await h.pushSession(createSessionFixture({ ...original, metadataVersion: original.metadataVersion + 1,
        metadata: { ...original.metadata!, sideChatUiRouteV1: {
          rendererId: 'other-renderer', recordPin: otherWorkflow,
        } } }));
      await vi.waitFor(() => expect(readSessionOwnerMetadataView(storage.getState().sessions[sessionId]!)
        ?.sideChatUiRouteV1?.recordPin).toEqual(otherWorkflow));

      await h.pressWorkflowEdit();

      expect(h.sideChats()).toEqual([]);
      await vi.waitFor(() => expect(h.editor()?.disabled).toBe(false));
      await h.send();
      const replacementId = await h.waitForSession(1);
      expect(replacementId).not.toBe(sessionId);
      expect(h.submitted[1]?.route?.recordPin).toEqual(initialWorkflow);
      expect(readSessionOwnerMetadataView(storage.getState().sessions[sessionId]!)?.sideChatUiRouteV1)
        .toEqual({ rendererId: 'other-renderer', recordPin: otherWorkflow });
    } finally { release(); }
  }, true);
}, 30_000);

it.each(['archived', 'deleted'] as const)('edits a Workflow again when its authoring Session is %s', async state => {
  await withSeedLifecycle(`workflow-sent-${state}`, false, async h => {
    await h.pressWorkflowEdit();
    await vi.waitFor(() => expect(h.editor()).toBeTruthy());
    const seedPrompt = h.draft()?.input;
    expect(seedPrompt).toBeTruthy();
    await h.edit(editedLifecyclePrompt);
    await h.send();
    await vi.waitFor(() => expect(h.submitted[0]?.text).toBe(editedLifecyclePrompt));
    await act(async () => h.heldStart.resolve(undefined));
    const firstSessionId = await h.waitForSession(0);
    const firstSession = storage.getState().sessions[firstSessionId]!;

    if (state === 'archived') {
      await h.pushSession({ ...firstSession, archivedAt: 2 });
      await vi.waitFor(() => expect(storage.getState().sessions[firstSessionId]?.archivedAt).toBe(2));
      await h.collapseSession(firstSessionId);
      await h.pressWorkflowEdit();
      await vi.waitFor(() => expect(h.sideChats()).toMatchObject([{ address: { sessionId: firstSessionId }, collapsed: false }]));
      expect(h.selectedWorkflows()[0]).toBe(firstSessionId);
      expect(h.editor()).toBeNull();
      expect(h.submitted).toHaveLength(1);
      await h.reload();
    } else {
      await h.deleteSession(firstSessionId);
      await vi.waitFor(() => expect(storage.getState().sessions[firstSessionId]).toBeUndefined());
    }
    expect(h.sideChats()).toEqual([]);
    await h.pressWorkflowEdit();
    await vi.waitFor(() => expect(h.editor()?.disabled).toBe(false));
    expect(h.draft()?.input).toBe(seedPrompt);
    expect(h.draft()?.launchUserAttemptId ?? null).toBeNull();
    await h.send();
    const secondSessionId = await h.waitForSession(1);
    expect(secondSessionId).not.toBe(firstSessionId);
    expect(h.submitted[1]).toMatchObject({ text: seedPrompt!.trim(), route: { recordPin: initialWorkflow } });
    expect(h.submitted[1]?.creationKey).not.toBe(h.submitted[0]?.creationKey);
    expect(h.selectedWorkflows()[0]).toBe(secondSessionId);
  }, true);
}, 30_000);

it('pins an unassigned authoring Side Chat to the Workflow on Edit', async () => {
  await withSeedLifecycle('workflow-edit-unassigned-chat', false, async h => {
    await h.pressWorkflowEdit();
    await vi.waitFor(() => expect(h.editor()).toBeTruthy());
    await h.send();
    await act(async () => h.heldStart.resolve(undefined));
    const first = await h.waitForSession(0);
    await h.closeSideChat(first);

    await h.pressWorkflowEdit();
    await vi.waitFor(() => expect(h.sideChats()).toMatchObject([{ address: { sessionId: first }, recordRef: initialWorkflow }]));
    await h.closeSideChat(first);

    const session = storage.getState().sessions[first]!;
    const ownerMetadata = readSessionOwnerMetadataView(session)!;
    const unassignedRoute = { rendererId: readSideChatRendererId()! };
    const readRoute = () => readSessionOwnerMetadataView(storage.getState().sessions[first]!)?.sideChatUiRouteV1;
    const release = registerSessionRealtimeTranscriptConsumer(first, h.scope.serverId);
    try {
      await h.pushSession({ ...session, metadataLayoutVersion: 1, metadataVersion: session.metadataVersion + 1,
        ownerMetadataView: { ...ownerMetadata, sideChatUiRouteV1: unassignedRoute },
      });
      await vi.waitFor(() => expect(readRoute()).toEqual(unassignedRoute));

      await h.pressWorkflowEdit();
      await vi.waitFor(() => expect(h.sideChats()).toMatchObject([{ address: { sessionId: first }, recordRef: initialWorkflow }]));
      expect(readRoute()?.recordPin).toEqual(initialWorkflow);
      expect(h.editor()).toBeNull();
      expect(h.submitted).toHaveLength(1);
    } finally { release(); }
  }, true);
}, 30_000);

it.each([['A', 'B'], ['B', 'A']] as const)('opens independent Social drafts beside post %s then post %s', async (first, second) => {
  const { default: socialPosts } = await import('@happier-dev/plugins-social/happier-plugin-ui/social-posts-native');
  await withSeedLifecycle('social-draft-placement', false, async h => {
    const linkedAccount = { accountId: 'alice', service: { pluginId: 'happier.social', localId: 'x' } };
    const project = (id: string) => ({ machineId: `machine-${id}`, directory: `/repo/${id}` });
    const rows = [second, first].map(id => ({
      id, account: linkedAccount, parts: [{ text: `Post ${id}` }], scheduledAt: Date.now() + 86_400_000, outcome: null,
      automation: { automationId: id, enabled: true, missedSchedules: [], project: project(id) },
    }));
    const record = (id: string) => ({ kind: 'happier.social/scheduled-post', id });
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'social-draft-placement', mountNonce: 'mount-1' },
      authorPlugin: { id: 'happier.social', version: '0.0.0' },
      surface: context => socialPosts({ ...context, activity: { active: true } }),
      surfaceContext: createSurfaceContextFixture({ accountScope: h.scope, locale: 'en-US', platform: 'web' }),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ detailsPane: { available: true } }),
      handlers: {
        executeAction: ({ action }): JsonValue => {
          const id = typeof action === 'string' ? action : action.localId;
          if (id === 'connectedServices.accounts.list') return {
            accounts: [{ account: { ref: linkedAccount, displayName: 'Alice', status: 'connected' } }],
          };
          return id === 'scheduled-list' ? { items: rows, nextCursor: null } : null;
        },
        publishCurrentUiContext: ({ enrichment }) => {
          h.publishSocialRecord(enrichment?.recordRef ? record(enrichment.recordRef.id) : null);
        },
        openSideChat: h.openSocialSideChat,
      },
    });
    try {
      const press = async (label: string) => {
        await page.press(await vi.waitFor(async () => {
          const button = (await page.getAllByRole('button')).find(({ name }) => name?.includes(label));
          expect(button, label).toBeDefined();
          return button!;
        }));
        await act(async () => { await vi.dynamicImportSettled(); });
      };
      for (const id of [first, second]) {
        await press(`Post ${id}`);
        await vi.waitFor(() => expect(h.readCurrentRecord()).toEqual(record(id)));
        await press('Draft with agent');
        await vi.waitFor(() => expect(h.editor()).toBeTruthy());
        expect.soft(h.readSocialDraftRecord() ?? null).toBeNull();
        expect(h.draft()).toMatchObject({ selectedMachineId: project(second).machineId, selectedPath: project(second).directory });
        await h.closeDraft();
        await press('Edit with an agent');
        await vi.waitFor(() => expect(h.editor()).toBeTruthy());
        expect(h.readSocialDraftRecord()).toEqual(record(id));
        expect(h.draft()).toMatchObject({ selectedMachineId: project(id).machineId, selectedPath: project(id).directory });
        await h.closeDraft();
      }
    } finally { await page.dispose(); }
  });
});

it('sends attachment review from the selected Social post and reopens its History row with Reclaim', async () => {
  const { default: socialPosts } = await import('@happier-dev/plugins-social/happier-plugin-ui/social-posts-native');
  await withSeedLifecycle('social-review-history', false, async h => {
    const linkedAccount = { accountId: 'alice', service: { pluginId: 'happier.social', localId: 'x' } };
    const rows = [
      { id: ambientSocialPost.id, text: 'Ambient post', machineId: 'other-machine', directory: '/elsewhere' },
      { id: 'selected-post', text: 'Selected post', machineId: machine.id, directory: '/Users/tester/project' },
    ].map(({ id, text, machineId, directory }) => ({
      id, account: linkedAccount, parts: [{ text }], scheduledAt: Date.now() + 86_400_000, outcome: null,
      automation: { automationId: id, enabled: true, missedSchedules: [], project: { machineId, directory } },
    }));
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'social-review-history', mountNonce: 'mount-1' },
      authorPlugin: { id: 'happier.social', version: '0.0.0' },
      surface: context => socialPosts({ ...context, activity: { active: true } }),
      surfaceContext: createSurfaceContextFixture({ accountScope: h.scope, locale: 'en-US', platform: 'web' }),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: {
        executeAction: ({ action }): JsonValue => {
          const id = typeof action === 'string' ? action : action.localId;
          if (id === 'connectedServices.accounts.list') return {
            accounts: [{ account: { ref: linkedAccount, displayName: 'Alice', status: 'connected' } }],
          };
          return id === 'scheduled-list' ? { items: rows, nextCursor: null } : null;
        },
        publishCurrentUiContext: ({ enrichment }) => {
          const ref = enrichment?.recordRef;
          h.publishSocialRecord(ref ? { id: ref.id,
            kind: buildQualifiedPluginContributionKey({ pluginId: 'happier.social', localId: ref.kind }),
          } : ambientSocialPost);
        },
        openSideChat: h.openSocialSideChat,
      },
    });
    try {
      const press = async (name: string) => page.press(await vi.waitFor(async () => {
        const buttons = await page.getAllByRole('button');
        const button = buttons.find(button => button.name?.includes(name));
        expect(button, `Missing ${name} in ${buttons.map(button => button.name).join(', ')}`).toBeDefined();
        return button!;
      }));
      expect(h.readCurrentRecord()).toEqual(ambientSocialPost);
      await press('Selected post');
      await press('Edit post…');
      await press('Add attachment');
      const pathField = document.querySelector<HTMLInputElement>('[aria-label="Attachment 1 workspace path"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(pathField, 'screens/cover.png');
        pathField.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await press('Review with agent');
      await act(async () => { await vi.dynamicImportSettled(); });
      expect(h.draft()).toMatchObject({ selectedMachineId: machine.id, selectedPath: '/Users/tester/project' });
      await h.send();
      h.heldStart.resolve(undefined);
      const sessionId = await h.waitForSession(0);
      const { recordPin } = h.submitted[0]!.route!;
      expect(recordPin).toEqual({ kind: 'happier.social/scheduled-post', id: 'selected-post' });
      expect(h.submitted[0]!.text).toContain('Scheduled post ID: selected-post.');
      const session = storage.getState().sessions[sessionId]!;
      expect(h.readCurrentRecord()).toEqual(recordPin);
      const release = registerSessionRealtimeTranscriptConsumer(sessionId, h.scope.serverId);
      try {
        await h.pushSession(createSessionFixture({ ...session, metadataVersion: session.metadataVersion + 1,
          metadata: { ...session.metadata!, sideChatUiRouteV1: { rendererId: 'incumbent-window', recordPin } },
        }));
        const node = (id: string) => document.querySelector<HTMLElement>('[data-testid="' + id + '"]');
        await act(async () => { node('side-chat-window-switcher')!.click(); await vi.dynamicImportSettled(); });
        await vi.waitFor(() => expect(h.readHistoryRequests()).toContainEqual(expect.objectContaining({
          associationKey: deriveSessionRecordAssociationKeyV1({ accountId: h.scope.accountId, record: recordPin! }),
        })));
        const row = await vi.waitFor(() => {
          const item = node('side-chat-switcher-record-' + sessionId);
          expect(item).not.toBeNull();
          return item!;
        });
        await act(async () => { row.click(); });
        await vi.waitFor(() => expect(node('side-chat-context-unavailable')).not.toBeNull());
        expect(h.container.querySelector(`[aria-label="${t('sideChat.reclaim')}"]`)).not.toBeNull();
        expect(readSessionOwnerMetadataView(storage.getState().sessions[sessionId]!)?.sideChatUiRouteV1?.rendererId)
          .toBe('incumbent-window');
      } finally { release(); }
    } finally { await page.dispose(); }
  });
});

it('preserves the occupied route for repeated pinned and unpinned Session Actions until Reclaim succeeds', async () => {
  await withSeedLifecycle('occupied-route', false, async h => {
    const target = h.registerSession(createSessionFixture({
      id: 'existing-side-chat', serverId: h.scope.serverId, metadata: {
        path: '/repo', host: 'runner', sideChatUiRouteV1: { rendererId: 'other-renderer', recordPin: lifecycleRecord },
      },
    }));
    const refusal = { status: 'unavailable', reason: 'route_claim_refused' };
    const reclaim = () => h.container.querySelector<HTMLElement>(`[aria-label="${t('sideChat.reclaim')}"]`);
    const browserOpen = createUiClientActionReverseHandler({ ...h.scope, isCurrent: () => true });
    const signal = new AbortController().signal;
    for (const record of [undefined, lifecycleRecord]) {
      await act(async () => {
        const { execution } = await browserOpen({
          v: 1, actionId: SIDE_CHAT_ACTION_IDS.open, input: { target, ...(record ? { record } : {}) },
          context: { surface: 'ui', authority: 'account_automation' },
        }, { signal });
        expect.soft(execution).toEqual({ ok: true, result: refusal });
      });
      await vi.waitFor(() => expect(reclaim()).not.toBeNull());
      await act(async () => { expect.soft(await h.openFromSession(target, record)).toEqual(refusal); });
      await vi.waitFor(() => expect(reclaim()).not.toBeNull());
    }
    const savedRenderer = () => {
      const session = storage.getState().sessions[target.sessionId];
      return session ? readSessionOwnerMetadataView(session)?.sideChatUiRouteV1?.rendererId : undefined;
    };
    expect(savedRenderer()).toBe('other-renderer');
    await act(async () => { reclaim()!.click(); });
    await vi.waitFor(() => expect(reclaim()).toBeNull());
    expect(savedRenderer()).toBe(readSideChatRendererId());
    await act(async () => { expect(await h.existingAction(target)).toEqual({ status: 'applied' }); });
  });
});

it.each(['other record', 'unpinned', 'recipient'] as const)('reports an unsettled plugin pin for %s while opening the transcript', async scenario => {
  await withSeedLifecycle('occupied-by-other-record', false, async h => {
    const other = { ...lifecycleRecord, id: 'other-design' };
    const recordPin = scenario === 'other record' ? other : undefined;
    const target = h.registerSession(createSessionFixture({
      id: 'existing-side-chat', serverId: h.scope.serverId,
      ...(scenario === 'recipient' ? { accessLevel: 'view' as const } : {}),
      metadata: {
        path: '/repo', host: 'runner', sideChatUiRouteV1: { rendererId: 'other-renderer', recordPin },
      },
    }));
    for (const attempt of ['first', 'again']) {
      await act(async () => {
        expect.soft(await h.openExistingFromPlugin(target, lifecycleRecord), attempt)
          .toMatchObject({ code: 'unavailable', diagnostics: [scenario === 'recipient' ? 'opened_without_record_in_shared_session' : 'route_claim_refused'] });
      });
      // The chat itself is on screen with its own pin and offers to take over.
      await vi.waitFor(() => expect(h.sideChats()).toHaveLength(1));
      if (scenario !== 'recipient') {
        await vi.waitFor(() => expect(h.container.querySelector(`[aria-label="${t('sideChat.reclaim')}"]`)).not.toBeNull());
      }
      expect(h.sideChats().map(chat => chat.recordRef)).toEqual([recordPin]);
    }
    // The same press without a record asks for the one its page shows.
    await act(async () => {
      const inherited = await h.openExistingFromPlugin(target, lifecycleRecord, true);
      expect.soft(inherited).toMatchObject({ code: 'unavailable',
        diagnostics: [scenario === 'recipient' ? 'opened_without_record_in_shared_session' : 'route_claim_refused'] });
      expect(await h.openExistingFromPlugin(target, lifecycleRecord, 'without record')).toBeNull();
    });
    expect(h.sideChats().map(chat => chat.recordRef)).toEqual([recordPin]);
    if (recordPin) {
      await act(async () => { expect(await h.openExistingFromPlugin(target, recordPin), 'the pinned record').toBeNull(); });
      await act(async () => { expect(await h.openExistingFromPlugin(target, recordPin, true), 'its own page').toBeNull(); });
    }
  });
});

it('uses the current renderer binding when activating an already open Side Chat', async () => {
  await withSeedLifecycle('side-chat-renderer-owner', false, async h => {
    const base = createSessionFixture({ id: 'existing-side-chat', serverId: h.scope.serverId });
    const target = h.registerSession(base);
    const release = registerSessionRealtimeTranscriptConsumer(target.sessionId, target.serverId);
    try {
      await act(async () => { expect(await h.openFromSession(target, initialWorkflow)).toEqual({ status: 'applied' }); });
      const session = storage.getState().sessions[target.sessionId]!;
      await h.pushSession(createSessionFixture({ ...base, metadataVersion: session.metadataVersion + 1,
        metadata: { path: '/repo', host: 'runner', sideChatUiRouteV1: { rendererId: 'other-renderer', recordPin: initialWorkflow } },
      }));
      await vi.waitFor(() => {
        const updated = storage.getState().sessions[target.sessionId]!;
        expect(readSessionOwnerMetadataView(updated)?.sideChatUiRouteV1?.rendererId).toBe('other-renderer');
      });
      await act(async () => h.reconnectRenderer('reconnected-side-chat-window'));
      const reclaim = () => h.container.querySelector<HTMLElement>(`[aria-label="${t('sideChat.reclaim')}"]`);
      await vi.waitFor(() => expect(reclaim()).not.toBeNull());

      const browserOpen = createUiClientActionReverseHandler({ ...h.scope, isCurrent: () => true });
      const open = async () => (await browserOpen({
        v: 1, actionId: SIDE_CHAT_ACTION_IDS.open, input: { target },
        context: { surface: 'ui', authority: 'account_automation' },
      }, { signal: new AbortController().signal })).execution;
      await act(async () => {
        expect(await open()).toEqual({ ok: true, result: { status: 'unavailable', reason: 'route_claim_refused' } });
      });
      await act(async () => { reclaim()!.click(); });
      await vi.waitFor(() => expect(reclaim()).toBeNull());
      await act(async () => { expect(await open()).toEqual({ ok: true, result: { status: 'applied' } }); });
    } finally { release(); }
  });
});

it.each(['view', 'edit'] as const)('keeps the saved Workflow chat when a recipient with %s access opens another Session', async accessLevel => {
  await withSeedLifecycle(`workflow-${accessLevel}-recipient-selection`, false, async h => {
    const writable = h.registerSession(createSessionFixture({ id: 'writable-workflow-chat', serverId: h.scope.serverId }));
    const recipient = h.registerSession(createSessionFixture({ id: 'shared-chat', serverId: h.scope.serverId, accessLevel }));
    await act(async () => { expect(await h.openFromSession(writable, initialWorkflow)).toEqual({ status: 'applied' }); });
    expect(h.selectedWorkflows()[0]).toBe(writable.sessionId);
    for (const attempt of ['first', 'again']) {
      await act(async () => {
        expect(await h.openFromSession(recipient, initialWorkflow), attempt)
          .toEqual({ status: 'unavailable', reason: 'opened_without_record_in_shared_session' });
      });
      // It is open all the same, and nobody is asked to take anything over.
      expect(h.sideChats().at(-1)).toMatchObject({ address: recipient, routeClaim: { status: 'applied' } });
    }
    expect(h.sideChats().at(-1)?.address).toEqual(recipient);
    expect(h.selectedWorkflows()[0]).toBe(writable.sessionId);
    await h.pressWorkflowEdit();
    await vi.waitFor(() => expect(h.sideChats().at(-1)?.address).toEqual(writable));
    expect(h.editor()).toBeNull();
  }, true);
}, 30_000);

it('uses a pushed record pin in the header and the Workflow Session selector', async () => {
  await withSeedLifecycle('workflow-pin-update', false, async h => {
    const base = createSessionFixture({ id: 'session-with-updated-pin', serverId: h.scope.serverId });
    const target = h.registerSession(base);
    const release = registerSessionRealtimeTranscriptConsumer(target.sessionId, target.serverId);
    try {
      await act(async () => { expect(await h.openFromSession(target, initialWorkflow)).toEqual({ status: 'applied' }); });
      expect(h.selectedWorkflows()).toEqual([target.sessionId, null]);
      const currentVersion = storage.getState().sessions[target.sessionId]!.metadataVersion;
      await h.pushSession(createSessionFixture({ ...base, metadataVersion: currentVersion + 1,
        metadata: { path: '/repo', host: 'runner', sideChatUiRouteV1: {
          rendererId: readSideChatRendererId()!, recordPin: otherWorkflow,
        } } }));
      await vi.waitFor(() => expect(readSessionOwnerMetadataView(storage.getState().sessions[target.sessionId]!)?.sideChatUiRouteV1?.recordPin)
        .toEqual(otherWorkflow));
      await vi.waitFor(() => expect(h.container.querySelector('[data-testid="side-chat-window-context"]')?.textContent)
        .toContain('Updated workflow'));
      expect(h.selectedWorkflows()).toEqual([null, target.sessionId]);
    } finally { release(); }
  });
});

it.each(['Design', 'Workflow', 'refused', 'viewer', 'plain', 'limit'] as const)(
  'carries the record attachment only from an eligible draft when picking a Recent Session (%s)',
  async scenario => {
    const synced = scenario === 'Workflow' || scenario === 'refused';
    await withSeedLifecycle(`switcher-draft-context-${scenario.toLowerCase()}`, synced, async h => {
      const session = h.registerSession(createSessionFixture({
        id: 'existing-chat', serverId: h.scope.serverId,
        ...(scenario === 'viewer' ? { accessLevel: 'view' as const } : {}),
        ...(scenario === 'refused' ? { metadata: { path: '/repo', host: 'runner',
          sideChatUiRouteV1: { rendererId: 'incumbent-window' } } } : {}),
      }));
      await act(async () => {
        expect((await h.openFromSession(session)).status).toBe(scenario === 'refused' ? 'unavailable' : 'applied');
      });
      await h.closeSideChat(session.sessionId);
      const owner = createExistingSessionComposerDocumentOwner({
        scope: h.scope, ref: { kind: 'session', sessionId: session.sessionId },
      });
      const tokenText = '[Issue](happier-ref:vendor:issue-42)';
      const previousText = `Make this shorter with ${tokenText}`;
      const previousMention = { kind: 'mention', ref: 'vendor:issue-42', tokenText,
        start: previousText.indexOf(tokenText), end: previousText.length };
      const previousAttachment = {
        v: 1 as const, instanceId: 'earlier-annotation', attachment: { pluginId: 'happier.app-context', localId: 'transcript-annotation' },
        key: 'earlier-note', value: { quote: 'An earlier note', note: 'For review', source: { kind: 'session',
          session: { serverId: h.scope.serverId, sessionId: session.sessionId }, messageId: 'message-1' } },
        presentation: { label: 'Earlier note', typeLabel: 'Annotation' },
      };
      await act(async () => owner.replaceDocument({ text: previousText,
        structuredInputMentions: [previousMention], composerAttachments: scenario === 'limit'
          ? Array.from({ length: MAX_COMPOSER_ATTACHMENT_INSTANCES_V1 }, (_, index) => ({
              ...previousAttachment, instanceId: `earlier-annotation-${index}`, key: `annotation-${index}`,
            }))
          : [previousAttachment] }));
      const beforeSwitch = owner.read().document;
      expect(beforeSwitch.structuredInputMentions).toHaveLength(1);
      const syncedComposer = () => {
        const content = h.remoteSessionDraft(session.sessionId)?.content;
        const document = content?.t === 'plain' ? content.v.document : undefined;
        return document && 'composer' in document ? document.composer : undefined;
      };
      if (synced) {
        expect(await flushSessionDraft({ scope: h.scope, address: { kind: 'session', sessionId: session.sessionId } }))
          .toMatchObject({ status: 'clean' });
        expect(syncedComposer()).toMatchObject({ text: { value: previousText }, attachments: { value: [previousAttachment] } });
      }
      const click = async (testId: string) => {
        const node = await vi.waitFor(() => {
          const button = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
          expect(button).not.toBeNull();
          return button!;
        });
        await act(async () => { node.click(); await vi.dynamicImportSettled(); });
      };
      const chooseRecent = async () => {
        await click('side-chat-window-switcher');
        await click('side-chat-switcher-recent-existing-chat');
        await vi.waitFor(() => expect(h.sideChats().some(chat => chat.address.sessionId === session.sessionId)).toBe(true));
      };
      if (scenario === 'Workflow') await h.pressWorkflowEdit();
      else if (scenario === 'plain') {
        await click('side-chat-launcher');
        await click('side-chat-switcher-new');
      } else await h.open();

      // A chat claimed by another window, or by this one before a reload, still opens: the record goes along.
      const carriesRecord = scenario === 'Design' || scenario === 'Workflow' || scenario === 'refused';
      await vi.waitFor(() => expect(h.editor()).toBeTruthy());
      const draftId = h.draftId();
      if (scenario === 'limit') await h.edit(editedLifecyclePrompt);
      const originalDraft = h.draft(draftId);
      launchAlerts.mockClear();
      await chooseRecent();
      if (scenario === 'limit') {
        expect(beforeSwitch.composerAttachments).toHaveLength(MAX_COMPOSER_ATTACHMENT_INSTANCES_V1);
        await vi.waitFor(() => expect(launchAlerts).toHaveBeenCalled());
        expect(owner.read().document).toEqual(beforeSwitch);
        const listedDraft = readNewSessionDraftProjectionFromRepository({ scope: h.scope, draftId, listedOnly: true });
        expect(listedDraft?.draft.input).toBe(editedLifecyclePrompt);
        return;
      }
      const saved = await vi.waitFor(() => {
        const { document } = owner.read();
        expect(document.composerAttachments).toHaveLength(carriesRecord ? 2 : 1);
        return document;
      });
      expect(saved.text).toBe(previousText);
      expect(saved.structuredInputMentions).toEqual(beforeSwitch.structuredInputMentions);
      expect(saved.composerAttachments[0]).toEqual(previousAttachment);
      if (synced) {
        await vi.waitFor(() => {
          expect(syncedComposer()).toMatchObject({
            text: { value: previousText }, attachments: { value: saved.composerAttachments },
          });
        });
      }

      if (carriesRecord) {
        const id = scenario === 'Workflow' ? initialWorkflow.id : lifecycleRecord.id;
        const label = scenario === 'Workflow' ? 'Release checklist' : 'Release';
        const structuredInput = buildComposerSnapshotStructuredInputMetaOverrides({
          text: saved.text, references: [], attachments: saved.composerAttachments,
        });
        expect(JSON.stringify(structuredInput)).toContain(id);
        expect(JSON.stringify(structuredInput)).toContain(label);
        const listedDraft = readNewSessionDraftProjectionFromRepository({ scope: h.scope, draftId, listedOnly: true });
        expect(listedDraft?.draft.input).toBe(originalDraft?.input);
        expect(readSessionOwnerMetadataView(storage.getState().sessions[session.sessionId]!)?.sideChatUiRouteV1?.recordPin)
          .toBeUndefined();

        await h.closeSideChat(session.sessionId);
        await chooseRecent();
        await vi.waitFor(() => expect(document.querySelector('[data-testid="side-chat-switcher-recent-existing-chat"]')).toBeNull());
        expect(owner.read().document.composerAttachments).toEqual(saved.composerAttachments);

        if (scenario === 'Design') {
          await h.closeSideChat(session.sessionId);
          const updated = {
            ...lifecycleSeed.currentUiContext,
            navigation: { ...lifecycleSeed.currentUiContext.navigation, title: 'Release · revision 15' },
            detail: { revision: 15 },
          };
          await h.open({ ...lifecycleSeed, currentUiContext: updated });
          await chooseRecent();
          const transferred = await vi.waitFor(() => {
            const document = owner.read().document;
            expect(document.composerAttachments[1]?.value).toMatchObject({
              navigation: { title: updated.navigation.title }, detail: { revision: 15 },
            });
            return document;
          });
          expect(transferred.composerAttachments).toHaveLength(2);
          expect(transferred.composerAttachments[0]).toEqual(previousAttachment);
          expect(transferred.text).toBe(previousText);
          expect(transferred.structuredInputMentions).toEqual(beforeSwitch.structuredInputMentions);
        }
      }
    }, scenario === 'Workflow');
  },
);

it('keeps both drafts after opening New Chat twice from the current Switcher', async () => {
  await withSeedLifecycle('switcher-two-drafts', false, async h => {
    const startDraft = async (control: string, text: string) => {
      const trigger = h.container.querySelector<HTMLElement>(`[data-testid="${control}"]`);
      expect(trigger).not.toBeNull();
      await act(async () => { trigger!.click(); await vi.dynamicImportSettled(); });
      const newChat = await vi.waitFor(() => {
        const button = document.querySelector<HTMLElement>('[data-testid="side-chat-switcher-new"]');
        expect(button).not.toBeNull();
        return button!;
      });
      await act(async () => { newChat.click(); });
      await vi.waitFor(() => expect(h.editor()).not.toBeNull());
      await h.edit(text);
      return h.draftId();
    };
    const first = await startDraft('side-chat-launcher', 'First draft from the Switcher');
    const second = await startDraft('side-chat-window-switcher', 'Second draft from the Switcher');
    expect(second).not.toBe(first);
    expect(h.draft(first)?.input).toBe('First draft from the Switcher');
    expect(h.draft(second)?.input).toBe('Second draft from the Switcher');
  });
});

it('refreshes the same Session’s outgoing record target from Recent, Active and For this record', async () => {
  await withSeedLifecycle('switcher-record-target', false, async h => {
    await h.open();
    await h.send();
    h.heldStart.resolve(undefined);
    const sessionId = await h.waitForSession(0);
    const owner = createExistingSessionComposerDocumentOwner({ scope: h.scope, ref: { kind: 'session', sessionId } });
    const text = 'Tighten this wording';
    const otherAttachment = {
      v: 1 as const, instanceId: 'earlier-page', attachment: { pluginId: 'happier.app-context', localId: 'current-screen' },
      key: 'current-screen', value: { navigation: { area: 'hub', screen: 'home' }, commands: [] },
      presentation: { label: 'Home', typeLabel: 'Current page' },
    };
    await act(async () => owner.replaceDocument({ text, structuredInputMentions: [], composerAttachments: [otherAttachment] }));
    await h.closeSideChat(sessionId);

    const choose = async (section: 'recent' | 'active' | 'record') => {
      const draftWindow = h.editor()!.closest('[data-testid="side-chat-window"]');
      const switcher = draftWindow?.querySelector<HTMLElement>('[data-testid="side-chat-window-switcher"]');
      expect(switcher).toBeTruthy();
      await act(async () => { switcher!.click(); await vi.dynamicImportSettled(); });
      const selector = '[data-testid="side-chat-switcher-' + section + '-' + sessionId + '"]';
      const row = await vi.waitFor(() => {
        const match = document.querySelector<HTMLElement>(selector);
        expect(match).not.toBeNull();
        return match!;
      });
      await act(async () => { row.click(); await vi.dynamicImportSettled(); });
      await vi.waitFor(() => expect(document.querySelector(selector)).toBeNull());
    };

    const beforeCancel = owner.read().document;
    await h.open({ ...lifecycleSeed, currentUiContext: { ...lifecycleSeed.currentUiContext, detail: { revision: 13 } } });
    const closeDraft = h.editor()!.closest('[data-testid="side-chat-window"]')
      ?.querySelector<HTMLElement>(`[aria-label="${t('common.close')}"]`);
    expect(closeDraft).toBeTruthy();
    await act(async () => { closeDraft!.click(); });
    expect(h.editor()).toBeNull();
    expect(owner.read().document).toEqual(beforeCancel);

    for (const [section, nodeId] of [['recent', 'title'], ['active', 'subtitle'], ['record', 'body']] as const) {
      const currentUiContext = { ...lifecycleSeed.currentUiContext, detail: { revision: 14, target: { nodeId } } };
      if (section === 'record') await act(async () => h.publishSocialRecord(lifecycleRecord));
      await h.open({ ...lifecycleSeed, currentUiContext });
      await choose(section);
      await vi.waitFor(() => {
        const saved = owner.read().document;
        const submitted = readHappierStructuredInputV1FromMeta(buildComposerSnapshotStructuredInputMetaOverrides({
          text: saved.text, references: [], attachments: saved.composerAttachments,
        }));
        expect(saved.text).toBe(text);
        expect(saved.composerAttachments).toHaveLength(1);
        expect(submitted?.composerAttachments?.[0]?.value).toMatchObject({
          entity: { reference: lifecycleRecord.id }, detail: { revision: 14, target: { nodeId } },
        });
      });
      expect(readSessionOwnerMetadataView(storage.getState().sessions[sessionId]!)?.sideChatUiRouteV1?.recordPin)
        .toEqual(lifecycleRecord);
    }

    const saved = owner.read().document;
    const differentRecord = { ...lifecycleRecord, id: 'other-design' };
    await h.open({
      ...lifecycleSeed,
      currentUiContext: { ...lifecycleSeed.currentUiContext,
        entity: { ...lifecycleSeed.currentUiContext.entity, reference: differentRecord.id } },
    }, differentRecord);
    await choose('record');
    expect(owner.read().document).toEqual(saved);
  });
});

it('keeps a record attachment out of a Session pinned to another record across Switcher sections', async () => {
  await withSeedLifecycle('switcher-other-pin', false, async h => {
    await h.open();
    await h.send();
    h.heldStart.resolve(undefined);
    const sessionId = await h.waitForSession(0);
    const owner = createExistingSessionComposerDocumentOwner({ scope: h.scope, ref: { kind: 'session', sessionId } });
    const text = 'Tighten this wording';
    const otherAttachment = {
      v: 1 as const, instanceId: 'earlier-issue', attachment: { pluginId: 'acme.issues', localId: 'issue' },
      key: 'issue-42', value: { title: 'Review the wording' }, presentation: { label: 'Issue 42', typeLabel: 'Issue' },
    };
    await act(async () => owner.replaceDocument({ text, structuredInputMentions: [], composerAttachments: [otherAttachment] }));
    const before = owner.read().document;
    const occupiedRoute = { rendererId: 'incumbent-window', recordPin: { ...lifecycleRecord, id: 'other-design' } };
    const holdHistory = createDeferred<void>();
    h.holdRecordHistory(holdHistory.promise);
    const release = registerSessionRealtimeTranscriptConsumer(sessionId, h.scope.serverId);
    try {
      const session = storage.getState().sessions[sessionId]!;
      await h.pushSession(createSessionFixture({ ...session, metadataVersion: session.metadataVersion + 1,
        metadata: { ...session.metadata!, sideChatUiRouteV1: occupiedRoute },
      }));
      await h.closeSideChat(sessionId);
      await act(async () => h.publishSocialRecord(lifecycleRecord));
      for (const section of ['recent', 'active', 'record'] as const) {
        if (section === 'record') holdHistory.resolve(undefined);
        await h.open();
        const draftWindow = h.editor()!.closest('[data-testid="side-chat-window"]');
        const switcher = draftWindow?.querySelector<HTMLElement>('[data-testid="side-chat-window-switcher"]');
        expect(switcher).toBeTruthy();
        await act(async () => { switcher!.click(); await vi.dynamicImportSettled(); });
        const row = () => document.querySelector<HTMLElement>(`[data-testid="side-chat-switcher-${section}-${sessionId}"]`);
        await vi.waitFor(() => expect(row()).not.toBeNull());
        await act(async () => { row()!.click(); await vi.dynamicImportSettled(); });
        await vi.waitFor(() => expect(row()).toBeNull());
        expect(h.container.querySelector(`[aria-label="${t('sideChat.reclaim')}"]`)).not.toBeNull();
        expect(readSessionOwnerMetadataView(storage.getState().sessions[sessionId]!)?.sideChatUiRouteV1).toEqual(occupiedRoute);
        const saved = owner.read().document;
        expect(saved.text).toBe(text);
        expect(saved.composerAttachments[0]).toEqual(otherAttachment);
        const submitted = readHappierStructuredInputV1FromMeta(buildComposerSnapshotStructuredInputMetaOverrides({
          text: saved.text, references: [], attachments: saved.composerAttachments,
        }));
        expect.soft(submitted?.composerAttachments?.map(attachment => attachment.instanceId), section)
          .toEqual([otherAttachment.instanceId]);
        await act(async () => owner.replaceDocument(before));
      }
    } finally { holdHistory.resolve(undefined); release(); }
  });
});

it.each([
  { placement: 'docked', savedPlacement: 'floating' },
  { placement: 'floating', savedPlacement: 'docked' },
] as const)('moves a covered draft to $placement through the placement Action', async ({ placement, savedPlacement }) => {
  await withSeedLifecycle(`covered-draft-${placement}`, false, async h => {
    await h.open();
    const press = async (label: string) => {
      const control = h.container.querySelector<HTMLElement>(`[aria-label="${label}"]`);
      expect(control).not.toBeNull();
      await act(async () => { control!.click(); });
    };
    await press(t('sideChat.dock'));
    if (savedPlacement === 'floating') await press(t('sideChat.float'));
    expect(readSideChatDeviceState(h.scope).placement).toBe(savedPlacement);

    const words = 'Keep these words in the covered draft';
    await h.edit(words);
    const draftId = h.draftId();
    const frame = (kind: 'docked' | 'floating') => kind === 'docked'
      ? h.editor()?.closest('[data-testid="side-chat-draft-docked"]')?.parentElement
      : h.editor()?.closest<HTMLElement>('[style*="translate3d"]');
    expect(getComputedStyle(frame(savedPlacement)!).display).not.toBe('none');

    const covering = h.registerSession(createSessionFixture({ id: 'covering-side-chat', serverId: h.scope.serverId }));
    await act(async () => { expect(await h.existingAction(covering)).toEqual({ status: 'applied' }); });
    expect(h.draftId()).toBe(draftId);
    expect(getComputedStyle(frame(savedPlacement)!).display).toBe('none');

    const actionContext = { surface: 'ui', serverId: h.scope.serverId, expectedAccountId: h.scope.accountId } as const;
    await act(async () => {
      expect(await invokeSideChatAction(SIDE_CHAT_ACTION_IDS.switch, {
        target: { serverId: h.scope.serverId, draft: true }, placement,
      }, actionContext)).toEqual({ status: 'applied' });
    });
    expect(getComputedStyle(frame(placement)!).display).toBe('none');
    await act(async () => {
      expect(await invokeSideChatAction(SIDE_CHAT_ACTION_IDS.close, { target: covering }, actionContext))
        .toEqual({ status: 'applied' });
    });
    expect(getComputedStyle(frame(placement)!).display).not.toBe('none');
    expect(h.draftId()).toBe(draftId);
    expect(h.draft(draftId)?.input).toBe(words);
    expect(readSideChatDeviceState(h.scope).placement).toBe(savedPlacement);
  });
});

it('refreshes the draft subject on reveal without reacting to context changes while covered', async () => {
  await withSeedLifecycle('covered-draft-subject', false, async h => {
    const placeholder = () => h.container.querySelector('[data-testid="lifecycle-placeholder"]')?.textContent;
    await act(async () => h.publishSocialRecord(lifecycleRecord, 'Original subject'));
    await h.open();
    expect(placeholder()).toContain('Original subject');
    const dock = h.container.querySelector<HTMLElement>(`[aria-label="${t('sideChat.dock')}"]`)!;
    await act(async () => { dock.click(); });
    const covering = h.registerSession(createSessionFixture({ id: 'covering-side-chat', serverId: h.scope.serverId }));
    await act(async () => { expect(await h.existingAction(covering)).toEqual({ status: 'applied' }); });
    const frame = h.editor()?.closest('[data-testid="side-chat-draft-docked"]')?.parentElement;
    expect(getComputedStyle(frame!).display).toBe('none');
    const coveredPlaceholder = placeholder();
    await act(async () => h.publishSocialRecord(lifecycleRecord, 'Updated subject'));
    expect(placeholder()).toBe(coveredPlaceholder);

    await act(async () => {
      expect(await invokeSideChatAction(SIDE_CHAT_ACTION_IDS.close, { target: covering },
        { surface: 'ui', serverId: h.scope.serverId, expectedAccountId: h.scope.accountId })).toEqual({ status: 'applied' });
    });
    expect(placeholder()).toContain('Updated subject');
  });
});

it('raises a Side Chat by click after its draft finishes behind another window', async () => {
  await withSeedLifecycle('side-chat-send-behind-window', false, async h => {
    const earlier = h.registerSession(createSessionFixture({ id: 'earlier-side-chat', serverId: h.scope.serverId }));
    await act(async () => { expect(await h.existingAction(earlier)).toEqual({ status: 'applied' }); });
    const windowSelector = '[data-testid="side-chat-window"]';
    const first = h.container.querySelector<HTMLElement>(windowSelector)!;
    expect(first).not.toBeNull();
    const frame = (window: HTMLElement) => window.closest<HTMLElement>('[style*="translate3d"]');
    const order = (window: HTMLElement) => Number(frame(window)!.style.zIndex);
    const press = async (window: HTMLElement) => {
      await act(async () => window.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
    };

    await h.open();
    await h.send();
    await vi.waitFor(() => expect(h.submitted).toHaveLength(1));
    await press(first);
    await act(async () => h.heldStart.resolve(undefined));
    const sentId = await h.waitForSession(0);
    const sent = await vi.waitFor(() => {
      const match = [...h.container.querySelectorAll<HTMLElement>(windowSelector)].find(window => window !== first);
      expect(match).toBeDefined();
      return match!;
    });
    expect(order(first)).toBeGreaterThan(order(sent));

    await press(sent);
    expect(order(sent)).toBeGreaterThan(order(first));
    await press(first);
    expect(order(first)).toBeGreaterThan(order(sent));
    await act(async () => {
      expect(await h.existingAction({ sessionId: sentId, serverId: h.scope.serverId })).toEqual({ status: 'applied' });
    });
    expect(order(sent)).toBeGreaterThan(order(first));
  });
});

it('sends the first turn to the reconnected renderer with the original record pin', async () => {
  await withSeedLifecycle('side-chat-reconnected-send', false, async h => {
    await h.open();
    await act(async () => h.reconnectRenderer('reconnected-side-chat-window'));
    expect(readSideChatRendererId()).toBe('reconnected-side-chat-window');
    await h.send();
    await vi.waitFor(() => expect(h.submitted).toHaveLength(1));
    expect(h.submitted[0]?.route).toEqual({ rendererId: 'reconnected-side-chat-window', recordPin: lifecycleRecord });
    await act(async () => h.heldStart.resolve(undefined));
    await h.waitForSession(0);
  });
});

it.each([false, true])('opens and sends the same seed again after its first Session (sync enabled: %s)', async synced => {
  await withSeedLifecycle(synced ? 'repeat-synced' : 'repeat-local', synced, async h => {
    await h.open();
    const first = h.editor();
    const originalId = h.draftId();
    await h.edit(editedLifecyclePrompt);
    if (synced) expect(h.remoteRecord(originalId)?.content).toBeTruthy();
    await h.send();
    await vi.waitFor(() => expect(h.submitted[0]?.text).toBe(editedLifecyclePrompt));
    await act(async () => h.heldStart.resolve(undefined));
    const firstSessionId = await h.waitForSession(0);
    expect(h.draft(originalId)?.input ?? '').toBe('');
    const tombstone = h.remoteRecord(originalId);
    if (synced) expect(tombstone?.content).toBeNull();

    await h.open();
    expect(h.editor()).not.toBe(first);
    h.expectFresh();
    const secondId = h.draftId();
    await flushSessionDraft(h.draftTarget(secondId));
    if (synced) {
      expect(h.remoteRecord(secondId)?.content).toBeTruthy();
      if (secondId === originalId) expect(h.remoteRecord(secondId)!.revision).toBeGreaterThan(tombstone!.revision);
    }
    await h.reload();
    expect(h.draft(secondId)?.input).toBe(lifecycleSeed.prompt);
    await h.open();
    h.expectFresh();
    await h.send();
    const secondSessionId = await h.waitForSession(1);
    expect(secondSessionId).not.toBe(firstSessionId);
    expect(h.submitted[1]?.creationKey).not.toBe(h.submitted[0]?.creationKey);
    expect(h.submitted[1]?.text).toBe(lifecycleSeed.prompt);
  });
});

it('keeps the existing editor when the same seed is pressed while Send waits for the Machine', async () => {
  await withSeedLifecycle('repeat-starting', false, async h => {
    await h.open();
    await h.edit(editedLifecyclePrompt);
    const editor = h.editor();
    await h.send();
    await vi.waitFor(() => expect(h.submitted[0]?.text).toBe(editedLifecyclePrompt));
    const firstAttempt = h.draft()?.launchUserAttemptId;
    expect(firstAttempt).toBeTruthy();
    await h.open();
    expect(h.editor()).toBe(editor);
    expect(h.editor()?.disabled).toBe(true);
    expect(h.draft()?.launchUserAttemptId).toBe(firstAttempt);
    expect(h.draft()?.input).toBe(editedLifecyclePrompt);
    expect(h.submitted).toHaveLength(1);
    await act(async () => h.heldStart.resolve(undefined));
    await h.waitForSession(0);
  });
});

it('opens a fresh seed when the previous draft was explicitly deleted', async () => {
  await withSeedLifecycle('repeat-deleted', false, async h => {
    await h.open();
    await h.edit(editedLifecyclePrompt);
    const editor = h.editor();
    let deleted = false;
    await act(async () => { deleted = await deleteSessionDraft(h.draftTarget(h.draftId())); });
    expect(deleted).toBe(true);
    expect(h.draft()).toBeUndefined();
    await h.open();
    expect(h.editor()).not.toBe(editor);
    h.expectFresh();
  });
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
                <CurrentUiContextProvider><SideChatHost enabled><Capture /><SideChatTitleStripLauncherSlot /></SideChatHost></CurrentUiContextProvider>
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
    await act(async () => { stack.__reactLayoutHandler({ nativeEvent: { layout: { x: 0, y: 0, width: 460, height: 56 } } }); });
    expect(rects).toHaveLength(1);
    expect(rects[0]).toMatchObject({ width: 460, height: 56 });
    expect(1440 - rects[0]!.x - 460).toBe(940 - rects[0]!.y - 56);
    // It lies over the page's bottom corner, so what stands at a page's or pane's foot keeps clear of it.
    expect(pageFootRoom).toBe(940 - rects[0]!.y);
    await act(async () => { stack.__reactLayoutHandler({ nativeEvent: { layout: { x: 0, y: 0, width: 0, height: 0 } } }); });
    expect(pageFootRoom).toBe(0);
  } finally {
    try { await act(async () => root.unmount()); } finally { account.dispose(); container.remove(); }
  }
});
