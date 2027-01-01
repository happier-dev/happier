import * as React from 'react';
import { StyleSheet } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { createNavigationPropMock } from '@/dev/testkit/mocks/reactNavigation';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';

const boundary = vi.hoisted(() => ({
  width: 1440,
  pathname: '/',
  params: {} as Record<string, string>,
  push: vi.fn(),
  replace: vi.fn(),
}));
vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({
    useWindowDimensions: () => ({
      width: boundary.width,
      height: 900,
      scale: 1,
      fontScale: 1,
    }),
  });
});
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('react-native-reanimated', async () =>
  (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock({
    settleTimingCallbacks: true,
  }),
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
      router: { push: boundary.push, replace: boundary.replace },
      // The route the shell is on: a navigation changes it and the shell renders the new screen.
      pathname: () => boundary.pathname,
      params: () => boundary.params,
    }).module,
);
vi.mock('expo-linear-gradient', () => ({ LinearGradient: 'LinearGradient' }));
vi.mock('@react-native-masked-view/masked-view', () => ({
  default: 'MaskedView',
}));
vi.mock('expo-glass-effect', () => ({ isLiquidGlassAvailable: () => false }));
vi.mock('expo-blur', () => ({ BlurView: 'BlurView' }));

const account = createProviderSettingsAccountHarness();
await (
  await import('@/dev/testkit/harness/syncSingletonLoader')
).loadPreparedSyncSingletonForTests({ prepareSessionDrafts: true });
// The App opens no composer before its stored drafts are read; a case that starts sooner fails or passes by read speed.
const { NewSessionDockedHost } = await import('./NewSessionDockedHost');
const {
  interceptNewSessionEntry,
  NewSessionShellHostProvider,
  useNewSessionDockBlocksComposerFocus,
  useNewSessionEntryRouter,
  useNewSessionShellHost,
  useOpenNewSession,
} = await import('../navigation/newSessionEntry');
const { holdNewSessionPickerReturn } = await import('../navigation/newSessionPickerReturns');
const { IconButton } = await import('@/components/ui/buttons/IconButton');
const { getStorage } = await import('@/sync/domains/state/storage');
const { PAGE_LIST_METRICS } =
  await import('@/components/ui/lists/pageListMetrics');
const { COMPOSER_CONTENT_HORIZONTAL_INSET } =
  await import('@/components/sessions/agentInput/composerContentInset');
const { layout } = await import('@/components/ui/layout/layout');
const { Pressable } = await import('react-native');
const { NavigationContext } = await import('expo-router/build/react-navigation/native/index');
const { HeaderHeightContext } = await import('expo-router/build/react-navigation/elements/index');
const { readComposerPresentationTarget } = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
const {
  SessionCockpitChromeRegistryProvider,
  useSessionCockpitBottomChromeHeightSetter,
  useSessionCockpitPageBottomClearance,
  useSessionCockpitComposerChromeHeight,
  useSessionCockpitComposerRects,
} = await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');

function ComposerRects() {
  return React.createElement('ComposerRects', { rects: useSessionCockpitComposerRects() });
}

/** The phone's tab bar under the page, and the page's read of how far floating chrome covers its bottom. */
function PhoneBarAndPage(props: Readonly<{ bar: number }>) {
  const setBar = useSessionCockpitBottomChromeHeightSetter();
  React.useLayoutEffect(() => setBar(props.bar), [props.bar, setBar]);
  return React.createElement('PageClearance', { value: useSessionCockpitPageBottomClearance(), composerHeight: useSessionCockpitComposerChromeHeight() });
}

/** The entry owner every New entry (Alt+N, palette, sidebar button) goes through. */
function Entry() {
  const open = useOpenNewSession();
  const shell = useNewSessionShellHost();
  return (
    <>
      <Pressable testID="open-dock" onPress={() => open()} />
      <Pressable testID="close-dock" onPress={shell?.close} />
      <Pressable testID="picked-on-page" onPress={() => shell?.returnToHost(String(shell.host.params.draftId), {})} />
      <Pressable testID="hand-off-created" onPress={() => shell?.host.onHandedOff('/session/s-created')} />
      {React.createElement('DockState', {
        visible: shell?.visible,
        draftId: shell?.host.params.draftId,
        blocksPageComposer: useNewSessionDockBlocksComposerFocus(),
      })}
    </>
  );
}

function Journey(props: Readonly<{ route?: React.ReactNode }> = {}) {
  return (
    <NavigationContext.Provider value={createNavigationPropMock()}>
      <HeaderHeightContext.Provider value={0}>
        <NewSessionShellHostProvider>
          <Entry />
          {props.route}
          <NewSessionDockedHost>
            <Pressable testID="page" />
          </NewSessionDockedHost>
        </NewSessionShellHostProvider>
      </HeaderHeightContext.Provider>
    </NavigationContext.Provider>
  );
}

// First in the file: the curtain starts once per page, and any earlier mount without one ends it.
it('queues the composer preload only after the launch curtain leaves', async () => {
  const { startTestLaunchCurtain } = await import('@/dev/testkit/harness/launchCurtainHarness');
  const { NewSessionScreenEntry } = await import('../NewSessionScreenEntry');
  const curtain = startTestLaunchCurtain();
  const preload = vi.spyOn(NewSessionScreenEntry, 'preload').mockResolvedValue(true);
  const queueIdle = vi.fn<(callback: IdleRequestCallback) => number>(() => 1);
  vi.stubGlobal('requestIdleCallback', queueIdle);
  vi.stubGlobal('cancelIdleCallback', () => {});
  const screen = await renderScreen(<NewSessionDockedHost />);
  try {
    expect(queueIdle).not.toHaveBeenCalled();
    await act(async () => { curtain.finish(); });
    expect(queueIdle).toHaveBeenCalledTimes(1);
    expect(preload).not.toHaveBeenCalled();
    queueIdle.mock.calls[0]![0]({ didTimeout: false, timeRemaining: () => 10 });
    expect(preload).toHaveBeenCalledTimes(1);
  } finally {
    await screen.unmount();
    curtain.dispose();
    preload.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('focuses the presented Home composer for an ordinary entry but docks a seeded entry', async () => {
  // Load the Home focus producer alongside the shell entry it feeds.
  await import('@/components/hub/composer/HubComposerSection');
  await account.restore({ settings: { newSessionPresentationModeV1: 'docked', glassPreset: 'solid' } });
  boundary.pathname = '/';
  const { registerHomeNewSessionComposerFocus } = await import('../navigation/newSessionComposerFocus');
  const focus = vi.fn(); // The native input focus effect is the boundary.
  const unregister = registerHomeNewSessionComposerFocus(focus);
  const screen = await renderScreen(<Journey />);
  try {
    await screen.pressByTestIdAsync('open-dock');
    expect(focus).toHaveBeenCalledOnce();
    expect(screen.tree.root.findByType('DockState' as never).props.visible).toBe(false);
    await act(async () => { interceptNewSessionEntry({ pathname: '/new', params: { prompt: 'Continue earlier work' } }); });
    expect(screen.tree.root.findByType('DockState' as never).props.visible).toBe(true);
    expect(focus).toHaveBeenCalledOnce();
  } finally {
    unregister();
    standardCleanup();
    await account.reset();
  }
});

it('opens the Wizard route from the shell when both Wizard and Docked are selected', async () => {
  await account.restore({ settings: { newSessionPresentationModeV1: 'docked', useEnhancedSessionWizard: true } });
  boundary.pathname = '/session/s-existing';
  const screen = await renderScreen(<Journey />);
  try {
    await screen.pressByTestIdAsync('open-dock');
    expect(screen.tree.root.findByType('DockState' as never).props.visible).toBe(false);
    expect(boundary.push).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/new' }));
  } finally {
    await screen.unmount();
    await account.reset();
    boundary.pathname = '/';
  }
});

it('keeps the entry router the Session list and the open Session hold while the dock opens', async () => {
  await account.restore({ settings: { newSessionPresentationModeV1: 'docked', glassPreset: 'solid' } });
  boundary.pathname = '/session/s-existing';
  const EntryRouter = () => React.createElement('EntryRouter', { router: useNewSessionEntryRouter() });
  const screen = await renderScreen(<Journey route={<EntryRouter />} />);
  const router = () => screen.tree.root.findByType('EntryRouter' as never).props.router;
  const dockVisible = () => screen.tree.root.findByType('DockState' as never).props.visible;
  try {
    const first = router();
    await screen.pressByTestIdAsync('open-dock');
    expect(dockVisible()).toBe(true);
    expect(router()).toBe(first);
    await screen.pressByTestIdAsync('close-dock');
    await act(async () => { first.push('/new?prompt=Hello'); });
    expect(dockVisible()).toBe(true);
  } finally {
    await screen.unmount();
    await account.reset();
  }
});

async function openDockedDraft(text: string, presentation: { newSessionPresentationModeV1?: 'docked' } = { newSessionPresentationModeV1: 'docked' }) {
  await account.restore({
    settings: { ...presentation, glassPreset: 'solid' },
  });
  const screen = await renderScreen(<Journey />);
  await screen.pressByTestIdAsync('open-dock');
  const visible = () => screen.tree.root.findByType('DockState' as never).props.visible;
  expect(visible()).toBe(true);
  const input = () =>
    screen.tree.root
      .findAllByProps({ testID: 'new-session-composer-input' })
      .find((node) => typeof node.props.onChangeText === 'function' && typeof node.props.value === 'string');
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(input()).toBeDefined();
  });
  await act(async () => input()!.props.onChangeText(text));
  const state = () =>
    screen.tree.root.findByType('DockState' as never).props as {
      visible: boolean;
      draftId: string;
    };
  return { screen, input, state };
}

/** The shell's resizable pane, found by the props it is driven through (its release and reset). */
const resizePanes = (screen: Awaited<ReturnType<typeof renderScreen>>) =>
  screen.tree.root.findAll((node) => typeof node.props.onCommitWidthPx === 'function' && node.props.testID === 'new-session-docked-resize');

const iconButton = (
  screen: Awaited<ReturnType<typeof renderScreen>>,
  testID: string,
) =>
  screen.tree.root.findAll(
    (node) => node.type === IconButton && node.props.testID === testID,
  );

describe('web shell Docked composer', () => {
  // Loading the whole New Session screen takes just over a minute here, longer than a hook's usual limit.
  beforeAll(async () => {
    await import('../NewSessionScreen');
  }, 240_000);
  afterEach(async () => {
    standardCleanup();
    await account.reset();
    boundary.width = 1440;
    boundary.pathname = '/';
    boundary.params = {};
    getStorage()
      .getState()
      .applyLocalSettings(
        { newSessionDockedWidthPx: null },
        { source: 'ui' },
      );
  });

  it('reoffers an identical prompt link on a fresh navigation and applies it once after a picker return', async () => {
    const { screen, input, state } = await openDockedDraft('Existing draft');
    const link = '/new?prompt=Linked%20text&permissionMode=bypassPermissions';
    const openLink = async () => {
      await act(async () => { expect(interceptNewSessionEntry(link)).toBe(true); });
    };
    await openLink();
    await screen.pressByTestIdAsync('prompt-link-keep');
    expect(input()?.props.value).toBe('Existing draft');
    await openLink();
    await act(async () => { holdNewSessionPickerReturn(state().draftId, { profileId: '' }); });
    await screen.pressByTestIdAsync('prompt-link-apply');
    await vi.waitFor(() => {
      expect(input()?.props.value).toBe('Existing draft\n\nLinked text');
      expect(screen.findByTestId('prompt-link-apply')).toBeNull();
    });
  });

  it('stops reading composer snapshots and link targets when prompt link details close', async () => {
    const targets = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
    const hints = await import('../modules/newSessionCheckoutChipModel');
    const subscribe = vi.spyOn(targets, 'subscribeComposerPresentationTarget');
    const review = vi.spyOn(hints, 'resolvePromptLinkCheckoutHint');
    const readSnapshot = vi.spyOn(targets, 'readMountedComposerPresentationSnapshot');
    const bannerSubscriptions = () => subscribe.mock.calls.filter(([, , options]) => options?.includePersistentSession === false).length;
    try {
      const { screen, input } = await openDockedDraft('Existing draft');
      expect(bannerSubscriptions()).toBe(0);
      expect(review).not.toHaveBeenCalled();
      await act(async () => { interceptNewSessionEntry('/new?prompt=Linked&project=acme%2Fapp'); });
      expect(bannerSubscriptions()).toBeGreaterThan(0);
      expect(review).toHaveBeenCalled();
      const enrollment = bannerSubscriptions();
      await screen.pressByTestIdAsync('prompt-link-hide');
      expect(screen.findByTestId('prompt-link-status-badge')).toBeTruthy();
      review.mockClear();
      readSnapshot.mockClear();
      await act(async () => input()!.props.onChangeText('Updated draft'));
      expect(bannerSubscriptions()).toBe(enrollment);
      expect(readSnapshot).not.toHaveBeenCalled();
      expect(review).not.toHaveBeenCalled();
    } finally {
      subscribe.mockRestore();
      review.mockRestore();
      readSnapshot.mockRestore();
    }
  });

  it('keeps the route mounted and delays composer work until signed in', async () => {
    const { startTestLaunchCurtain } = await import('@/dev/testkit/harness/launchCurtainHarness');
    const curtain = startTestLaunchCurtain();
    const queueIdle = vi.fn<(callback: IdleRequestCallback) => number>(() => 1);
    const cancelIdle = vi.fn();
    vi.stubGlobal('requestIdleCallback', queueIdle);
    vi.stubGlobal('cancelIdleCallback', cancelIdle);
    let routeMounts = 0;
    let setSignedIn: React.Dispatch<React.SetStateAction<boolean>>;
    function Route() {
      React.useEffect(() => { routeMounts += 1; }, []);
      return <Pressable testID="sign-in-route" />;
    }
    function Shell() {
      const [signedIn, set] = React.useState(false);
      setSignedIn = set;
      return <NewSessionDockedHost enabled={signedIn}><Route /></NewSessionDockedHost>;
    }
    const screen = await renderScreen(<Shell />);
    try {
      await act(async () => { curtain.finish(); });
      expect(queueIdle).toHaveBeenCalledTimes(0);
      await act(async () => setSignedIn(true));
      expect(queueIdle).toHaveBeenCalledTimes(1);
      expect(routeMounts).toBe(1);
      await act(async () => setSignedIn(false));
      expect(cancelIdle).toHaveBeenCalledWith(1);
      expect(routeMounts).toBe(1);
    } finally {
      await screen.unmount();
      curtain.dispose();
      vi.unstubAllGlobals();
    }
  });

  it('leaves the page outside the retained composer clickable and blocks the hidden panel', async () => {
    const { screen, input } = await openDockedDraft('Interactive composer');
    const wrapper = () => screen.findAllHostsByTestId('new-session-docked-surface')[0]!;
    expect(StyleSheet.flatten(wrapper().props.style).pointerEvents).toBe('box-none');
    expect(input()?.props.editable).not.toBe(false);
    await act(async () => input()!.props.onChangeText('Still interactive'));
    expect(input()?.props.value).toBe('Still interactive');
    await act(async () => iconButton(screen, 'new-session-docked-collapse')[0]!.props.onPress());
    expect(StyleSheet.flatten(wrapper().props.style).pointerEvents).toBe('none');
    await screen.unmount();
  });

  it('carries its draft actions and its way out quietly on the status row', async () => {
    const { t } = await import('@/text');
    const { screen } = await openDockedDraft('Refactor the billing retry loop');
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(iconButton(screen, 'new-session-draft-delete')).toHaveLength(1);
    });
    // On a wide card "Start another" keeps its label (628a55bdf58); the rest are icons.
    const [startAnother] = screen.findAllHostsByTestId('new-session-draft-start-another');
    expect(startAnother?.props.accessibilityLabel).toBe(t('sessionDrafts.startAnother'));
    expect(iconButton(screen, 'new-session-draft-start-another')).toHaveLength(0);
    for (const testID of [
      'new-session-draft-delete',
      'new-session-docked-collapse',
      'new-session-composer-close',
    ]) {
      const [button] = iconButton(screen, testID);
      expect(button, testID).toBeDefined();
      expect(button!.props.accessibilityLabel, testID).toBeTruthy();
      expect(button!.props.tooltip, testID).toBe(
        button!.props.accessibilityLabel,
      );
    }
    await act(async () => screen.unmount());
  });

  // Owner 2026-12-15: the status row says real state only; a draft's kind is never a status label.
  it('keeps a plain draft\'s actions on its status row without naming the draft there', async () => {
    const { screen } = await openDockedDraft('Refactor the billing retry loop');
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(iconButton(screen, 'new-session-composer-close')).toHaveLength(1);
    });
    const { t } = await import('@/text');
    // A real status (Machine, launch) may still show; the draft's kind never does.
    const statusText = screen.findAllHostsByTestId('agent-input-connection-status-text').flatMap((node) => node.findAll((child) => typeof child.props.children === 'string').map((child) => child.props.children as string)).join(' ');
    expect(statusText).not.toContain(t('sessionDrafts.new.action'));
    expect(screen.getTextContent()).not.toContain(t('sessionDrafts.new.action'));
    await act(async () => screen.unmount());
  });

  it('collapses to a pill in its seat and restores the same draft through the entry owner', async () => {
    const { screen, input, state } = await openDockedDraft(
      'Keep this docked draft',
    );
    const draftId = state().draftId;
    const firstInput = input();
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(iconButton(screen, 'new-session-docked-collapse')).toHaveLength(1);
    });
    await act(async () =>
      iconButton(screen, 'new-session-docked-collapse')[0]!.props.onPress(),
    );
    expect(screen.findAllHostsByTestId('new-session-docked-retained')[0]?.props).toMatchObject({
      pointerEvents: 'none',
      importantForAccessibility: 'no-hide-descendants',
    });
    expect(input()).toBe(firstInput);
    expect(screen.findAllHostsByTestId('new-session-docked-pill')).toHaveLength(
      1,
    );
    await vi.waitFor(() =>
      expect(
        screen.findAllHostsByTestId('new-session-docked-pill-dot'),
      ).toHaveLength(1),
    );
    expect(state().visible).toBe(true);

    // Alt+N, the palette and the sidebar button share this entry: it restores rather than starting over.
    await screen.pressByTestIdAsync('open-dock');
    expect(screen.findAllHostsByTestId('new-session-docked-pill')).toHaveLength(
      0,
    );
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(input()?.props.value).toBe('Keep this docked draft');
    });
    expect(state().draftId).toBe(draftId);
    expect(input()).toBe(firstInput);

    await act(async () =>
      iconButton(screen, 'new-session-docked-collapse')[0]!.props.onPress(),
    );
    await screen.pressByTestIdAsync('new-session-docked-pill');
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(input()?.props.value).toBe('Keep this docked draft');
    });
    expect(state().draftId).toBe(draftId);

    await act(async () =>
      iconButton(screen, 'new-session-docked-collapse')[0]!.props.onPress(),
    );
    await screen.pressByTestIdAsync('close-dock');
    expect(screen.findAllHostsByTestId('new-session-docked-pill')).toHaveLength(
      0,
    );
    await screen.pressByTestIdAsync('open-dock');
    expect(screen.findAllHostsByTestId('new-session-docked-pill')).toHaveLength(
      0,
    );
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(input()?.props.value).toBe('Keep this docked draft');
    });
    expect(input()).toBe(firstInput);
    await act(async () => screen.unmount());
  });

  // R9 UN P1-1: the folded dock stays mounted (its document stays readable) but must not redraw the New Session
  // screen for every navigation or window resize while it is hidden.
  it('keeps the folded composer still across navigation and resize while hidden', async () => {
    const { createCommittedFiberRenderCounter, readTestRendererRoot } = await import('@/dev/testkit/performance/committedFiberCounts');
    const { NewSessionScreen } = await import('../NewSessionScreen');
    await account.restore({ settings: { newSessionPresentationModeV1: 'docked', glassPreset: 'solid' } });
    const counter = createCommittedFiberRenderCounter();
    let root: ReturnType<typeof readTestRendererRoot> | undefined;
    const measured = () => <React.Profiler id="docked" onRender={() => { if (root) counter.onCommitRoot(root()); }}>
      <Journey />
    </React.Profiler>;
    const screen = await renderScreen(measured());
    root = readTestRendererRoot(screen.tree.root);
    await screen.pressByTestIdAsync('open-dock');
    const input = () => screen.tree.root.findAllByProps({ testID: 'new-session-composer-input' })
      .find((node) => typeof node.props.onChangeText === 'function' && typeof node.props.value === 'string');
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(input()).toBeDefined();
    }, { timeout: 10_000 });
    await act(async () => input()!.props.onChangeText('Keep this folded draft'));
    const retainedInput = input();
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(iconButton(screen, 'new-session-docked-collapse')).toHaveLength(1);
    }, { timeout: 10_000 });
    await act(async () => iconButton(screen, 'new-session-docked-collapse')[0]!.props.onPress());
    expect(screen.findAllHostsByTestId('new-session-docked-pill')).toHaveLength(1);
    await act(async () => {});

    counter.start();
    for (const pathname of ['/reviews', '/discussions', '/machines']) {
      boundary.pathname = pathname;
      await screen.update(measured());
    }
    boundary.width = 1280;
    await screen.update(measured());
    await act(async () => {});
    for (let index = 0; index < 6; index += 1) {
      await act(async () => {
        const state = getStorage().getState();
        state.applySettingsLocal({ showLineNumbers: !state.settings.showLineNumbers });
      });
    }
    const hidden = counter.read();
    counter.stop();
    expect(hidden.rendersFor(NewSessionScreen)).toBe(0);
    expect(hidden.renders.get('NewSessionScreenInner') ?? 0).toBe(0);
    boundary.pathname = '/';
    await screen.update(measured());
    await screen.pressByTestIdAsync('new-session-docked-pill');
    await vi.waitFor(() => expect(input()?.props.value).toBe('Keep this folded draft'));
    expect(input()).toBe(retainedInput);
    await act(async () => screen.unmount());
  });

  it('folds a pending start with Continue later and reopens the same activation', async () => {
    const { RunnerActivationProjectionV1Schema } = await import('@happier-dev/protocol/ephemeralRunner/projection');
    const { ephemeralRunnerActivationPathV1 } = await import('@happier-dev/protocol/ephemeralRunner/routes');
    const { SESSION_DRAFT_V2_ROUTE_LIST, SESSION_DRAFT_V2_ROUTE_READ } = await import('@happier-dev/protocol/drafts/sessionDraftsV2');
    const { encodeBase64 } = await import('@/encryption/base64');
    const { writeNewSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
    const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    const activationId = crypto.randomUUID();
    const draftId = crypto.randomUUID();
    const homeServerIdentityId = 'srv_runner_home';
    const accountId = 'account-a';
    const workspace = { kind: 'choose_on_endpoint' } as const;
    const target = 'linux-x64';
    // The pending projection has no signed claim, so any well-formed public key will do.
    const signingKey = encodeBase64(new Uint8Array(1_952).fill(7), 'base64url');
    const authoringCommitment = encodeBase64(new Uint8Array(32).fill(7), 'base64url');
    const projection = RunnerActivationProjectionV1Schema.parse({
      activationId, draftId, homeServerIdentityId, creatorAccountId: accountId, creatorTokenEpoch: 1,
      activationExpiresAt: null, workspace, sessionId: 'runner-session', machineId: 'runner-machine',
      activationSigningPublicKey: signingKey, authoringCommitment,
      artifact: { product: 'happier-runner', version: '0.3.0', target, sha256: 'a'.repeat(64) },
      endpointFactsRecipient: { mode: 'plain', creatorAccountId: accountId },
      state: 'pending', closeReason: null, claim: null, endpointFacts: null,
    });
    const readActivation = vi.fn(() => ({ body: projection }));
    const restored = await account.restore({
      accountId, serverIdentityId: homeServerIdentityId, currentAccount: true,
      settings: { newSessionPresentationModeV1: 'docked', glassPreset: 'solid' },
      httpAnswers: {
        [SESSION_DRAFT_V2_ROUTE_LIST]: { body: { items: [] } },
        [SESSION_DRAFT_V2_ROUTE_READ]: { body: { status: 'absent' } },
        [ephemeralRunnerActivationPathV1(activationId)]: { select: readActivation },
      },
    });
    const scope = { accountId, serverId: resolveServerProfileScopeIdForIdentifier(restored.serverId) };
    const activation = { v: 1, activationId, createdOnDeviceLabel: 'Creating device' } as const;
    await act(async () => {
      writeNewSessionDraft({
        scope, draftId, materializationIntent: 'userEdit',
        patch: { text: 'Keep this pending start', authoring: {
          executionTarget: { kind: 'temporary_computer', serverId: scope.serverId, artifactTarget: target, workspace },
          temporaryComputerActivationRef: activation,
        } },
      });
    });
    const screen = await renderScreen(<Journey />);
    try {
      await act(async () => {
        expect(interceptNewSessionEntry({ pathname: '/new', params: { draftId, spawnServerId: scope.serverId } })).toBe(true);
      });
      expect(screen.tree.root.findByType('DockState' as never).props).toMatchObject({ draftId, visible: true });
      expect(readNewSessionDraftFromRepository({ scope, draftId })?.temporaryComputerActivationRef).toEqual(activation);
      const continueLater = 'temporary-computer-continue-later';
      const pill = 'new-session-docked-pill';
      await vi.waitFor(async () => {
        await act(async () => {});
        expect(screen.findByTestId('new-session-draft-loading')).toBeNull();
        expect(readActivation).toHaveBeenCalled();
        expect(screen.findByTestId(continueLater)).not.toBeNull();
      });
      await screen.pressByTestIdAsync(continueLater);
      await vi.waitFor(() => expect(screen.findAllHostsByTestId(pill)).toHaveLength(1));

      await screen.pressByTestIdAsync(pill);
      await vi.waitFor(() => expect(screen.findAllHostsByTestId(pill)).toHaveLength(0));
      expect(screen.findByTestId(continueLater)).not.toBeNull();
      expect(screen.tree.root.findByType('DockState' as never).props.draftId).toBe(draftId);
      expect(readNewSessionDraftFromRepository({ scope, draftId })?.temporaryComputerActivationRef).toEqual(activation);
    } finally {
      await screen.unmount();
    }
  });

  it('folds to its pill when Open takes the person to the Session it started, uncovering that Session composer', async () => {
    const { screen, state } = await openDockedDraft('Start this in the dock');
    boundary.push.mockClear();
    // Send hands the draft to the created Session in place; the dock offers Open on its status row.
    await screen.pressByTestIdAsync('hand-off-created');
    const open = () => screen.tree.root.findAll((node) => node.props.testID === 'new-session-docked-open' && typeof node.props.onPress === 'function');
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(open().length).toBeGreaterThan(0);
    });
    boundary.push.mockImplementationOnce((href: string) => { boundary.pathname = href; });
    await act(async () => { open()[0]!.props.onPress(); });
    await act(async () => { screen.update(<Journey />); });
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(screen.findAllHostsByTestId('new-session-docked-pill')).toHaveLength(1);
    });
    expect(boundary.push.mock.calls.map((call) => call[0])).toContain('/session/s-created');
    expect(screen.findAllHostsByTestId('new-session-docked-retained')[0]?.props.pointerEvents).toBe('none');
    expect(state().visible).toBe(true);
    // The Session was opened: the next New no longer announces it.
    await screen.pressByTestIdAsync('new-session-docked-pill');
    await vi.waitFor(() => expect(screen.findAllHostsByTestId('new-session-docked-pill')).toHaveLength(0));
    expect(open()).toHaveLength(0);
    await act(async () => screen.unmount());
  });

  it('closes on a phone when Open takes the person to the Session it started, where nothing folds to a pill', async () => {
    boundary.width = 390;
    const { screen, state } = await openDockedDraft('Start this in the dock');
    boundary.push.mockClear();
    await screen.pressByTestIdAsync('hand-off-created');
    const open = () => screen.tree.root.findAll((node) => node.props.testID === 'new-session-docked-open' && typeof node.props.onPress === 'function');
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(open().length).toBeGreaterThan(0);
    });
    boundary.push.mockImplementationOnce((href: string) => { boundary.pathname = href; });
    await act(async () => { open()[0]!.props.onPress(); });
    await act(async () => { screen.update(<Journey />); });
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(state().visible).toBe(false);
    });
    expect(boundary.push.mock.calls.map((call) => call[0])).toContain('/session/s-created');
    expect(screen.findAllHostsByTestId('new-session-docked-pill')).toHaveLength(0);
    await act(async () => screen.unmount());
  });

  it.each([1440, 390])('makes way at %i however the person opens the Session it started, never for another, and keeps the next text', async (width) => {
    boundary.width = width;
    const { screen, state, input } = await openDockedDraft('Start this in the dock');
    // The sidebar, a tab, the Inbox, search and a link all end in the shown route.
    const show = async (pathname: string) => {
      boundary.pathname = pathname;
      await act(async () => { screen.update(<Journey />); });
    };
    const pills = () => screen.findAllHostsByTestId('new-session-docked-pill').length;
    await screen.pressByTestIdAsync('hand-off-created');
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(input()?.props.value).toBe('');
    });
    await act(async () => input()!.props.onChangeText('What I ask next'));
    await show('/session/s-other');
    await show('/');
    expect(state().visible).toBe(true);
    expect(pills()).toBe(0);
    await show('/session/s-created');
    // A phone has no pill to fold to: the composer has closed, also on the screen that opened it.
    if (width === 390) await show('/');
    expect(state().visible).toBe(width !== 390);
    expect(pills()).toBe(width === 390 ? 0 : 1);
    await screen.pressByTestIdAsync(width === 390 ? 'open-dock' : 'new-session-docked-pill');
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(input()?.props.value).toBe('What I ask next');
    });
    // The person opened it again, so it stays.
    expect(state().visible).toBe(true);
    expect(pills()).toBe(0);
    const { newSessionBackgroundLaunches } = await import('../modules/newSessionBackgroundLaunches');
    expect(newSessionBackgroundLaunches.read().latest).toBeNull();
    await act(async () => screen.unmount());
  });

  it('uncovers the page a composer link opened and keeps the draft', async () => {
    const { screen, state, input } = await openDockedDraft('Read the release notes');
    const pills = () => screen.findAllHostsByTestId('new-session-docked-pill').length;
    await screen.pressByTestIdAsync('agent-input-profile-chip');
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(screen.findAllHostsByTestId('start-as-edit-all').length).toBeGreaterThan(0);
    });
    expect(pills()).toBe(0);
    boundary.push.mockClear();
    await screen.pressByTestIdAsync('start-as-edit-all');
    await vi.waitFor(() => expect(pills()).toBe(1));
    expect(boundary.push).toHaveBeenCalledTimes(1);
    expect(state().visible).toBe(true);
    await screen.pressByTestIdAsync('new-session-docked-pill');
    await vi.waitFor(() => expect(pills()).toBe(0));
    expect(input()?.props.value).toBe('Read the release notes');

    // A page that returns its choice to the draft (Add a computer) opens the composer it had folded.
    await act(async () => iconButton(screen, 'new-session-docked-collapse')[0]!.props.onPress());
    await vi.waitFor(() => expect(pills()).toBe(1));
    await screen.pressByTestIdAsync('picked-on-page');
    await vi.waitFor(() => expect(pills()).toBe(0));
    await act(async () => screen.unmount());
  });

  it('keeps saying the Session started once it has a title, with one Open to watch it (J-SESSION UX1)', async () => {
    const { screen } = await openDockedDraft('Fix the billing retry');
    await screen.pressByTestIdAsync('hand-off-created');
    const { t } = await import('@/text');
    const { createSessionFixture } = await import('@/dev/testkit');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    await act(async () => {
      getStorage().getState().applySessions([createSessionFixture({
        id: 's-created',
        serverId: getActiveServerSnapshot().serverId,
        metadata: { ...createSessionFixture().metadata!, summary: { text: 'Billing retry fix', updatedAt: 1 } },
      })]);
    });
    const rendered = () => JSON.stringify(screen.tree.toJSON());
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(rendered()).toContain(t('sessionDrafts.startedTitled', { title: 'Billing retry fix' }));
    });
    expect(screen.tree.root.findAll((node) => node.props.testID === 'new-session-docked-open' && typeof node.props.onPress === 'function').length).toBeGreaterThan(0);
    await act(async () => screen.unmount());
  });

  it('never says Session started for a Session whose launch failed (R75)', async () => {
    const { screen } = await openDockedDraft('Start this in the dock');
    await screen.pressByTestIdAsync('hand-off-created');
    const rendered = () => JSON.stringify(screen.tree.toJSON());
    const { t } = await import('@/text');
    const started = t('session.transcriptNavigation.sessionStarted');
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(rendered()).toContain(started);
    });
    // The launch owns the first message and settles it failed with its typed reason.
    await act(async () => {
      getStorage().getState().upsertPendingMessage('s-created', {
        id: 'first-turn', localId: 'first-turn', createdAt: 1, updatedAt: 2, source: 'local_outbound', text: 'Start this in the dock',
        displayText: 'Start this in the dock', rawRecord: {}, pendingLaunch: { state: 'failed', message: 'Agent startup failed.', draftId: null },
      } as never);
    });
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(rendered()).not.toContain(started);
      expect(rendered()).toContain('Agent startup failed.');
    });
    await act(async () => screen.unmount());
  });

  it('says on Home that the draft is open below only while it is, and shows the folded draft itself', async () => {
    const { t } = await import('@/text');
    const { HubComposerSection } = await import('@/components/hub/composer/HubComposerSection');
    const { screen, state } = await openDockedDraft('Tidy the release notes');
    await screen.update(<Journey route={<HubComposerSection suggestions="none" />} />);
    const { draftId } = state();
    expect(screen.findAllHostsByTestId('hub-composer-held')).toHaveLength(1);
    const held = () => screen.getTextContent();
    expect(held()).toContain(t('homeComposer.draftOpenBelow'));
    await act(async () => iconButton(screen, 'new-session-docked-collapse')[0]!.props.onPress());
    await vi.waitFor(() => expect(held()).toContain('Tidy the release notes'));
    expect(held()).not.toContain(t('homeComposer.draftOpenBelow'));
    await screen.pressByTestIdAsync('hub-composer-held');
    expect(held()).toContain(t('homeComposer.draftOpenBelow'));
    expect(state().draftId).toBe(draftId);
    await act(async () => screen.unmount());
  });

  it('opens Docked for an Account that never chose a presentation', async () => {
    const { screen, input } = await openDockedDraft('First draft', {});
    expect(input()?.props.value).toBe('First draft');
    expect(screen.findAllHostsByTestId('new-session-docked-host').length).toBeGreaterThan(0);
    await act(async () => screen.unmount());
  });

  it('opens at the Session composer width, resizes from both edges up to the page column, keeps the width on this device and resets on request', async () => {
    const { screen } = await openDockedDraft('Wide draft');
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(resizePanes(screen).length).toBeGreaterThan(0);
    });
    const pane = () => resizePanes(screen)[0]!;
    const min = PAGE_LIST_METRICS.dialogWidthPx.default;
    // The Session composer's width in this pane (the window, without a measured shell): the reading width,
    // inside the composer's own side insets.
    const composerWidth = Math.min(layout.maxWidth, 1440 - COMPOSER_CONTENT_HORIZONTAL_INSET * 2);
    // It may widen past the composer, up to the column inside the same side insets.
    const columnWidth = 1440 - COMPOSER_CONTENT_HORIZONTAL_INSET * 2;
    expect(pane().props).toMatchObject({
      resizeEdge: 'both',
      minWidthPx: min,
      widthPx: composerWidth,
      maxWidthPx: columnWidth,
    });
    await act(async () => pane().props.onCommitWidthPx(1200));
    expect(pane().props.widthPx).toBe(1200);
    await act(async () => pane().props.onCommitWidthPx(640));
    expect(getStorage().getState().localSettings.newSessionDockedWidthPx).toBe(
      640,
    );
    expect(pane().props.widthPx).toBe(640);
    // A width kept from a wider window never draws past this one.
    await act(async () => {
      getStorage()
        .getState()
        .applyLocalSettings(
          { newSessionDockedWidthPx: 5000 },
          { source: 'ui' },
        );
    });
    expect(pane().props.widthPx).toBe(columnWidth);
    await act(async () => pane().props.onResetRequest());
    expect(getStorage().getState().localSettings.newSessionDockedWidthPx).toBeNull();
    expect(pane().props.widthPx).toBe(composerWidth);
    await act(async () => screen.unmount());
  });

  it('shares dock width and reset with the agent settings Action and honors the same disabled policy', async () => {
    const { screen } = await openDockedDraft('Shared width');
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const executor = createDefaultActionExecutor();
    const context = { surface: 'agent', authority: 'account_automation', serverId: account.serverId } as const;
    await act(async () => {
      const result = await executor.execute('settings.set', { anchor: 'appearance.newSessionDockedWidth', value: 640 }, context);
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    });
    expect(resizePanes(screen)[0]!.props.widthPx).toBe(640);
    await act(async () => {
      expect(await executor.execute('settings.set', { anchor: 'appearance.newSessionDockedWidth', value: null }, context)).toMatchObject({ ok: true });
    });
    expect(getStorage().getState().localSettings.newSessionDockedWidthPx).toBeNull();
    await act(async () => {
      const state = getStorage().getState();
      state.applySettings({ ...state.settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui', 'agent'] } } }) },
        (state.settingsVersion ?? 0) + 1);
      await resizePanes(screen)[0]!.props.onCommitWidthPx(700);
      expect(await executor.execute('settings.set', { anchor: 'appearance.newSessionDockedWidth', value: 700 }, context)).toMatchObject({ ok: false });
    });
    expect(getStorage().getState().localSettings.newSessionDockedWidthPx).toBeNull();
    await act(async () => screen.unmount());
  });

  it('keeps the exact composer and its open-surface lifetime current across desktop and phone widths', async () => {
    const { NewSessionComposerCard } = await import('./NewSessionComposerCard');
    const { screen } = await openDockedDraft('Unsent café é 👩🏽‍💻 日本語');
    const document = () => screen.tree.root.findByType(NewSessionComposerCard).props.panelProps.composerDocument!;
    const original = document();
    const before = original.readCurrentDocumentSnapshot();
    expect(before).not.toBeNull();
    expect(original.scopeSignal?.aborted).toBe(false);
    try {
      for (const width of [390, 360, 1440]) {
        boundary.width = width;
        await screen.update(<Journey />);
        // Saving the folder or model moves the stored draft, never the Composer's own revision.
        expect.soft(original.scopeSignal?.aborted, 'resizing must not retire an open Composer dialog').toBe(false);
        expect.soft(original.readCurrentDocumentSnapshot(), 'the original mounted document must stay current').toMatchObject({
          ref: before!.ref, revision: before!.revision, text: before!.text,
        });
        expect.soft(document().readCurrentDocumentSnapshot()).toMatchObject({
          ref: before!.ref, revision: before!.revision, text: before!.text,
        });
      }
    } finally {
      await screen.unmount();
    }
  });

  it.each([1440, 390])('reopens the exact composer after Team sign-in at width %s', async (width) => {
    boundary.width = width;
    const { screen, input, state } = await openDockedDraft('Keep this draft after sign-in');
    const draftId = state().draftId;
    const { buildNewSessionDraftContinueRoute } = await import('@/components/sessions/drafts/newSessionDraftNavigation');
    const { teamSignInOrigin, resolveTeamSignInDestination } = await import('@/components/teams/entry/teamSignInHome');
    const { default: NewSessionRoute } = await import('@/app/(app)/new');
    const scope = getStorage().getState().settingsScope!;
    const origin = buildNewSessionDraftContinueRoute(draftId, scope);
    const destination = new URL(resolveTeamSignInDestination({
      teamId: 'team-willow',
      serverId: scope.serverId,
      returnTo: teamSignInOrigin({ pathname: origin.pathname, search: new URLSearchParams(origin.params).toString() }),
    }), 'https://app.test');

    boundary.pathname = '/teams/team-willow/sign-in';
    await screen.update(<Journey />);
    // A desktop keeps the draft open in front of every page; a phone keeps it on its own screen.
    expect(state().visible).toBe(width === 1440);

    boundary.pathname = destination.pathname;
    boundary.params = Object.fromEntries(destination.searchParams);
    await screen.update(<Journey route={<NewSessionRoute />} />);
    expect(boundary.replace).toHaveBeenCalledWith('/');

    boundary.pathname = '/';
    boundary.params = {};
    await screen.update(<Journey />);
    await vi.waitFor(() => {
      expect(state()).toMatchObject({ draftId, visible: true });
      expect(input()?.props.value).toBe('Keep this draft after sign-in');
    });
    await screen.unmount();
  });

  it('keeps the phone-width dock full width, without a resize edge or collapse', async () => {
    boundary.width = 390;
    const { screen } = await openDockedDraft('Phone draft');
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(
        screen.findAllHostsByTestId('new-session-composer-close').length,
      ).toBeGreaterThan(0);
    });
    expect(screen.findAllHostsByTestId('new-session-docked-resize-resize-left')).toHaveLength(0);
    expect(screen.findAllHostsByTestId('new-session-docked-resize-resize-right')).toHaveLength(0);
    expect(iconButton(screen, 'new-session-docked-collapse')).toHaveLength(0);
    await act(async () => screen.unmount());
  });

  it('lets a fresh detail host read the retained draft after navigation and closes reads on retirement', async () => {
    const { createComposerPresentationHostHandlers } = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
    const { createPluginSurfaceHostApi } = await import('@/components/plugins/surfaces/createPluginSurfaceHostApi');
    const { screen, state } = await openDockedDraft('Unsent café 日本語');
    const ref = { kind: 'newSession' as const, instanceId: state().draftId };
    const surface = { pluginId: 'acme.fixture', contributionId: 'details', surfaceId: 'fresh-details',
      placement: 'appSurface' as const, platform: 'web' as const, channel: 'internal' as const, resourceScope: [], diagnostics: [] };
    const request = { version: 1 as const, requestId: 'composer-scope-read', surface, method: 'readComposer' as const, payload: { ref } };
    boundary.pathname = '/plugins/happier.triage/triage/e,pr,54';
    await screen.update(<Journey />);
    const handlers = createComposerPresentationHostHandlers({ scope: getStorage().getState().settingsScope!, mountedComposer: ref,
      owner: { identity: { pluginId: 'acme.fixture', localId: 'details' }, occurrenceId: 'fresh', surfaceInstanceKey: 'fresh-details' } });
    const api = createPluginSurfaceHostApi({ surfaceContext: surface, handlers });
    try {
      for (const width of [1440, 390, 360, 1440]) {
        boundary.width = width;
        await screen.update(<Journey />);
        expect(await api.handleRequest(request)).toMatchObject({ status: 'ready', snapshot: { ref, text: 'Unsent café 日本語' } });
      }
      await screen.pressByTestIdAsync('close-dock');
      const { ComposerReadResultV1Schema } = await import('@happier-dev/protocol/plugins/ui/composer');
      expect(ComposerReadResultV1Schema.parse(await api.handleRequest(request))).toEqual({ status: 'unavailable', reason: 'scopeClosed', requestId: request.requestId });
    } finally {
      handlers.dispose();
      await screen.unmount();
    }
  });

  // Owner 2026-12-17: on a desktop the open draft stays in front of every page until the person folds or closes it.
  it('stays open in front of every page on a desktop, and leaves the composer commands to the page it did not open on', async () => {
    boundary.width = 1440;
    boundary.pathname = '/actions';
    const { screen, input, state } = await openDockedDraft('Desktop draft');
    const draftId = state().draftId;
    const firstInput = input();
    const retained = () => screen.findAllHostsByTestId('new-session-docked-retained')[0];
    const blocksPage = () => screen.tree.root.findByType('DockState' as never).props.blocksPageComposer;
    expect(blocksPage()).toBe(true);
    for (const pathname of ['/session/s-other', '/settings/appearance', '/plugins/happier.triage/triage/e,pr,4']) {
      boundary.pathname = pathname;
      await screen.update(<Journey />);
      await act(async () => {});
      expect(state().visible, pathname).toBe(true);
      expect(retained()?.props.pointerEvents, pathname).not.toBe('none');
      expect(input(), pathname).toBe(firstInput);
      expect(input()!.props.value).toBe('Desktop draft');
      // The page's own composer keeps its focus and keys; the draft takes them back when it is used.
      expect(blocksPage(), pathname).toBe(false);
    }
    // Its own pickers are pages about this very draft: the card never covers the choice it asked for.
    boundary.pathname = '/new/pick/machine';
    await screen.update(<Journey />);
    await act(async () => {});
    expect(state().visible).toBe(false);
    boundary.pathname = '/settings/appearance';
    await screen.update(<Journey />);
    await act(async () => {});
    expect(state().visible).toBe(true);
    expect(state().draftId).toBe(draftId);
    await act(async () => screen.unmount());
  });

  // A phone's card spans the window and has no fold, so there another screen still hides it.
  it('stays with the screen that opened it on a phone: another screen hides it and its draft comes back on return', async () => {
    boundary.width = 390;
    boundary.pathname = '/actions';
    const { screen, input, state } = await openDockedDraft('Phone draft');
    const draftId = state().draftId;
    // Actions -> PRs & Issues -> PR #4 View details: the dock must not cover that screen's controls.
    boundary.pathname = '/plugins/happier.triage/triage/e,pr,4';
    await screen.update(<Journey />);
    await act(async () => {});
    // Hidden, not retired: nothing on this screen is covered or reachable through it, and its composer document
    // stays registered, so a picker that opened from it (Triage's entry picker) still reads it by its exact ref.
    const retained = () => screen.findAllHostsByTestId('new-session-docked-retained')[0];
    expect(retained()?.props.pointerEvents).toBe('none');
    expect(readComposerPresentationTarget({ kind: 'newSession', instanceId: draftId })).not.toBeNull();
    boundary.pathname = '/actions';
    await screen.update(<Journey />);
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(retained()?.props.pointerEvents).not.toBe('none');
    });
    expect(state().draftId).toBe(draftId);
    expect(input()!.props.value).toBe('Phone draft');
    await act(async () => screen.unmount());
  });

  it('keeps the desktop page clearance when the dock opens and closes', async () => {
    await account.restore({ settings: { newSessionPresentationModeV1: 'docked', glassPreset: 'solid' } });
    const screen = await renderScreen(<SessionCockpitChromeRegistryProvider><Journey /><PhoneBarAndPage bar={0} /></SessionCockpitChromeRegistryProvider>);
    const clearance = () => (screen.tree.root.findByType('PageClearance' as never).props as { value: number }).value;
    expect(clearance()).toBe(0);
    await screen.pressByTestIdAsync('open-dock');
    const dock = () => screen.tree.root.findAll((node) => node.props.testID === 'new-session-docked-host' && typeof node.props.onLayout === 'function');
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(dock().length).toBeGreaterThan(0);
    });
    await act(async () => dock()[0]!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 720, height: 200 } } }));
    expect(clearance()).toBe(0);
    // Deliver the overlay scaffold's measured composer wrapper to the real registry as well.
    const wrapper = screen.findByTestId('new-session-docked-composer-layer');
    expect(wrapper).toBeDefined();
    await act(async () => wrapper!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 720, height: 200 } } }));
    expect(screen.tree.root.findByType('PageClearance' as never).props.composerHeight).toBe(0);
    await screen.pressByTestIdAsync('new-session-docked-collapse');
    expect(clearance()).toBe(0);
    await screen.pressByTestIdAsync('new-session-docked-pill');
    expect(clearance()).toBe(0);
    await screen.pressByTestIdAsync('close-dock');
    await act(async () => {});
    expect(clearance()).toBe(0);
    await act(async () => screen.unmount());
  });

  it('keeps the phone bar clearance when the dock opens and closes', async () => {
    boundary.width = 390;
    await account.restore({ settings: { newSessionPresentationModeV1: 'docked', glassPreset: 'solid' } });
    const tree = () => <SessionCockpitChromeRegistryProvider><Journey /><PhoneBarAndPage bar={60} /><ComposerRects /></SessionCockpitChromeRegistryProvider>;
    const screen = await renderScreen(tree());
    const clearance = () => (screen.tree.root.findByType('PageClearance' as never).props as { value: number }).value;
    expect(clearance()).toBe(60);
    await screen.pressByTestIdAsync('open-dock');
    const dock = () => screen.tree.root.findAll((node) => node.props.testID === 'new-session-docked-host' && typeof node.props.onLayout === 'function');
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(dock().length).toBeGreaterThan(0);
    });
    await act(async () => dock()[0]!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 180 } } }));
    expect(clearance()).toBe(60);
    // The pet rests clear of the card it can see here: its seat above the bar, gone again with the card.
    const composerRects = () => screen.tree.root.findByType('ComposerRects' as never).props.rects as readonly { x: number; y: number; width: number; height: number }[];
    expect(composerRects()).toHaveLength(1);
    expect(composerRects()[0]).toMatchObject({ height: 180, y: 900 - 60 - 8 - 180 });
    expect(composerRects()[0]!.x + composerRects()[0]!.width / 2).toBeCloseTo(195, 3);
    await screen.pressByTestIdAsync('close-dock');
    await act(async () => {});
    expect(clearance()).toBe(60);
    expect(composerRects()).toEqual([]);
    await act(async () => screen.unmount());
  });

  it('asks the draft delete question and names the draft by its own name, never an attached item\'s label', async () => {
    const { screen, state } = await openDockedDraft('Review the branch\nCheck the tests.');
    const { presentActionApproval } = await import('@/components/approvals/actionApprovalPresentation');
    const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { writeNewSessionDraft, writeSessionDraftLocalSupplement } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
    const scope = getActiveServerAccountScope();
    if (!scope) throw new Error('Expected the restored Account scope');
    const draftId = state().draftId;
    await act(async () => {
      writeNewSessionDraft({ scope, draftId, materializationIntent: 'seeded', patch: { authoring: { sessionName: 'Saved review' } } });
      writeSessionDraftLocalSupplement({ scope, address: { kind: 'newSession', draftId }, patch: {
        newSessionLocalState: { selectedSecretId: null, composerAttachmentSeeds: [{
          instanceId: 'entry-seed', pluginId: 'happier.triage', attachmentLocalId: 'entry',
          value: { key: 'entry:4', value: { v: 1 }, presentation: { label: 'happier-dev/triage-qa-sandbox#4' } },
        }] },
      } });
    });
    const confirmation = presentActionApproval({ actionId: 'session.draft.delete', actionArgs: { draftId }, kind: 'confirmation' });
    expect(confirmation.title).toBe('Delete this draft?');
    // The same name as its row in the list; the attached item is not the draft.
    expect(confirmation.summary).toBe('Saved review');
    expect(JSON.stringify(confirmation)).not.toContain('happier-dev/triage-qa-sandbox#4');
    expect(JSON.stringify(confirmation)).not.toContain(draftId);
    await screen.unmount();
  });

  it('carries a Bot draft\'s actions on its name line and names it as a Bot in its folded dock', async () => {
    const { screen, state } = await openDockedDraft('Make a helpful Bot');
    const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { writeNewSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
    const { NEW_BOT_SEED } = await import('@/components/sessions/bots/newBotDraft');
    const { t } = await import('@/text');
    const scope = getActiveServerAccountScope();
    if (!scope) throw new Error('Expected the restored Account scope');
    await act(async () => { writeNewSessionDraft({ scope, draftId: state().draftId, materializationIntent: 'seeded', patch: { authoring: NEW_BOT_SEED } }); });
    await vi.waitFor(() => expect(screen.findAllHostsByTestId('new-bot-draft-header').length).toBeGreaterThan(0));
    // Owner 2026-12-15: Start another, Delete draft, fold and close end the name line; no status row names the kind.
    const header = screen.findAllHostsByTestId('new-bot-draft-header')[0]!;
    for (const testID of ['new-session-draft-start-another', 'new-session-draft-delete', 'new-session-docked-collapse', 'new-session-composer-close']) {
      expect(header.findAll((node) => node.props.testID === testID && typeof node.props.onPress === 'function').length, testID).toBeGreaterThan(0);
    }
    const statusText = screen.findAllHostsByTestId('agent-input-connection-status-text').flatMap((node) => node.findAll((child) => typeof child.props.children === 'string').map((child) => child.props.children as string)).join(' ');
    expect(statusText).not.toContain(t('bots.new'));
    expect(screen.getTextContent()).not.toContain(t('sessionDrafts.new.action'));
    await act(async () => iconButton(screen, 'new-session-docked-collapse')[0]!.props.onPress());
    await vi.waitFor(() => expect(screen.findAllHostsByTestId('new-session-docked-pill')).toHaveLength(1));
    expect(screen.findAllHostsByTestId('new-session-docked-pill')[0]!.props.accessibilityLabel).toBe(t('bots.new'));
    expect(screen.getTextContent()).toContain(t('bots.new'));
    // QA-RERUN-1113 F5: a request to delete it names a bot draft, through the same draft identity; the person's own
    // Delete asks the plain question (owner 2026-12-15).
    const { presentActionApproval } = await import('@/components/approvals/actionApprovalPresentation');
    expect(presentActionApproval({ actionId: 'session.draft.delete', actionArgs: { draftId: state().draftId } }).title)
      .toContain(t('sessionDrafts.botActionTitles.delete'));
    const confirm = presentActionApproval({ actionId: 'session.draft.delete', actionArgs: { draftId: state().draftId }, kind: 'confirmation' });
    expect(confirm.title).toBe(t('sessionDrafts.delete.confirmTitle'));
    // F6 (UI refinements ruling): a named draft folds to its name; "New bot" shows only until it has one.
    await act(async () => { writeNewSessionDraft({ scope, draftId: state().draftId, materializationIntent: 'seeded', patch: { authoring: { sessionName: 'Nightly build watcher' } } }); });
    await vi.waitFor(() => expect(screen.findAllHostsByTestId('new-session-docked-pill')[0]!.props.accessibilityLabel).toBe('Nightly build watcher'));
    expect(presentActionApproval({ actionId: 'session.draft.delete', actionArgs: { draftId: state().draftId }, kind: 'confirmation' }).summary)
      .toContain('Nightly build watcher');
    // COPY-NOUN-HUNT-1113: every draft Action names the Bot draft through the same identity, not just Delete.
    expect(presentActionApproval({ actionId: 'session.draft.open', actionArgs: { draftId: state().draftId } }).title)
      .toContain(t('sessionDrafts.botActionTitles.open'));
    await screen.unmount();
  });


  it('does not re-render the retained hidden docked composer on route pathname changes', async () => {
    const { CurrentRouteLocationProvider, readCurrentRouteLocation } = await import('@/components/appShell/workspace/currentRouteLocation');
    const { NewSessionScreenEntry } = await import('../NewSessionScreenEntry');
    let setLocation!: React.Dispatch<React.SetStateAction<ReturnType<typeof readCurrentRouteLocation> | null>>;
    const MemoJourney = React.memo(Journey);
    function RouteHarness() {
      const [location, setLoc] = React.useState<ReturnType<typeof readCurrentRouteLocation> | null>(() => readCurrentRouteLocation('/', {}));
      setLocation = setLoc;
      return (
        <CurrentRouteLocationProvider value={location}>
          <MemoJourney />
        </CurrentRouteLocationProvider>
      );
    }
    await account.restore({ settings: { newSessionPresentationModeV1: 'docked', glassPreset: 'solid' } });
    const screen = await renderScreen(<RouteHarness />);
    // Open once so the retained composer mounts, then close it so it stays retained & hidden.
    await screen.pressByTestIdAsync('open-dock');
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(screen.findAllHostsByTestId('new-session-docked-host')).toHaveLength(1);
    });
    await screen.pressByTestIdAsync('close-dock');
    await act(async () => {});
    expect(screen.tree.root.findByType('DockState' as never).props.visible).toBe(false);

    // Count how often the retained DockedComposer / NewSessionDockedRuntime re-renders
    // when route pathname changes while the dock is closed.
    const { resolveOverlayPointerEvents } = await import('@/components/ui/overlays/resolveOverlayPointerEvents');
    const overlaySpy = vi.spyOn(
      await import('@/components/ui/overlays/resolveOverlayPointerEvents'),
      'resolveOverlayPointerEvents',
    );
    expect(typeof resolveOverlayPointerEvents).toBe('function');
    expect(NewSessionScreenEntry).toBeDefined();
    overlaySpy.mockClear();

    for (const nextPath of ['/session/s1', '/session/s2', '/settings', '/machines', '/projects', '/session/s3']) {
      await act(async () => {
        setLocation(readCurrentRouteLocation(nextPath, {}));
      });
    }

    // Neither NewSessionDockedRuntime nor hidden DockedComposer should re-render on route changes.
    expect(overlaySpy).toHaveBeenCalledTimes(0);
    overlaySpy.mockRestore();
    await screen.unmount();
  });
});
