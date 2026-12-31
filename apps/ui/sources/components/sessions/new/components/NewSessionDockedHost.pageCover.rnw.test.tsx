// @vitest-environment jsdom
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { createNavigationPropMock } from '@/dev/testkit/mocks/reactNavigation';
import { loadPreparedSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const dimensions = vi.hoisted(() => ({ width: 1440, pathname: '/' }));
const WINDOW_HEIGHT = 900;
const DOCK_HEIGHT = 184;

// jsdom has no layout engine: the browser boundary answers how tall the docked stack is, through the
// ResizeObserver react-native-web reports onLayout from and the box height it then reads.
vi.hoisted(() => {
  class ImmediateResizeObserver {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      queueMicrotask(() =>
        this.callback(
          [{ target } as ResizeObserverEntry],
          this as unknown as ResizeObserver,
        ),
      );
    }
    unobserve() {}
    disconnect() {}
  }
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver =
    ImmediateResizeObserver;
  // The composer's reading anchor measures text ranges, which jsdom leaves out.
  Range.prototype.getBoundingClientRect ??= () => document.body.getBoundingClientRect();
});

vi.mock('react-native', async () => {
  const mock = await (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock();
  const windowSize = () => ({ width: dimensions.width, height: WINDOW_HEIGHT, scale: 1, fontScale: 1 });
  return { ...mock, useWindowDimensions: windowSize };
});
vi.mock(
  '@/components/ui/forms/MultiTextInput',
  async () => await import('@/components/ui/forms/MultiTextInput.web'),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('react-native-reanimated', async () => {
  const { createReanimatedModuleMock } =
    await import('@/dev/testkit/mocks/reanimated');
  const { View, Text, ScrollView } =
    await (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock();
  const mock = createReanimatedModuleMock({ settleTimingCallbacks: true });
  const animated = { ...mock.default, View, Text, ScrollView };
  return { ...mock, ...animated, default: animated };
});
vi.mock('react-native-safe-area-context', async () =>
  (
    await import('@/dev/testkit/mocks/safeAreaContext')
  ).createSafeAreaContextMock(),
);
vi.mock(
  'expo-router',
  async () => ({
    ...(await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/' }).module,
    usePathname: () => dimensions.pathname,
  }),
);
vi.mock('expo-linear-gradient', () => ({ LinearGradient: 'div' }));
vi.mock('@react-native-masked-view/masked-view', () => ({ default: 'div' }));
vi.mock('expo-glass-effect', () => ({ isLiquidGlassAvailable: () => false }));
vi.mock('expo-blur', () => ({ BlurView: 'div' }));
vi.mock('@expo/vector-icons', async () =>
  (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock(),
);

vi.mock('@/utils/web/radixCjs', async () => {
  const { createRadixCjsRealModule } = await import('@/dev/testkit/mocks/radixCjs');
  return await createRadixCjsRealModule();
});

const account = createProviderSettingsAccountHarness();
await loadPreparedSyncSingletonForTests({ prepareSessionDrafts: true });
const { NewSessionDockedHost } = await import('./NewSessionDockedHost');
const {
  NewSessionShellHostProvider,
  useNewSessionShellHost,
  useOpenNewSession,
  interceptNewSessionEntry,
} = await import('../navigation/newSessionEntry');
const { NavigationContext } = await import('@react-navigation/native');
const { HeaderHeightContext } = await import('@react-navigation/elements');
const { Dimensions, Text } = await import('react-native');
const { SessionCockpitChromeRegistryProvider } =
  await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
const { KeyboardShortcutProvider } =
  await import('@/keyboard/KeyboardShortcutProvider');
const { ItemList } = await import('@/components/ui/lists/ItemList');
const { MultiPaneHost } = await import('@/components/ui/panels/MultiPaneHost');
const { FloatingChromeClearedFrame } = await import('@/components/ui/layout/FloatingChromeClearedFrame');
const { RetainedPresentationSlotBinder, RetainedPresentationSlotsProvider } =
  await import('@/components/ui/presentation/retainedPresentationSlots');
const { PagePinnedBar, usePageFieldOpen } = await import('@/components/ui/layout/PagePinnedBar');
await import('../NewSessionScreen');

afterEach(async () => {
  await account.reset();
});

let shell: ReturnType<typeof useNewSessionShellHost> = null;
function HomeLikePage() {
  const open = useOpenNewSession();
  shell = useNewSessionShellHost();
  return (
    <>
      <button type="button" data-testid="open-dock" onClick={() => open()}>
        New session
      </button>
      <ItemList testID="home-page">
        <Text testID="home-last-row">Show QR</Text>
      </ItemList>
    </>
  );
}

function bottomPadding(host: HTMLElement): number {
  const scroller = host.querySelector<HTMLElement>(
    '[data-testid="home-page"]',
  )!;
  const content = scroller.firstElementChild as HTMLElement;
  return Number.parseFloat(content.style.paddingBottom || '0');
}

it('opens and closes Save as default from the page-owned + menu and persists the current instructions', async () => {
  const { t } = await import('@/text');
  const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
  const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
  const { answerSourceDeclaredAccountPluginForHome, prepareSourceDeclaredAccountPluginsForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
  const {
    PluginAccountStorageMutationRequestV1Schema, PluginAccountStorageMutationResponseV1Schema,
    PluginAccountStorageReadResponseV1Schema, PluginAccountStorageRowV1Schema,
  } = await import('@happier-dev/protocol/plugins/data/accountKvV1');
  const { PromptDocBodyV1Schema } = await import('@happier-dev/protocol/prompts/library/promptDocV2');
  const { PROMPT_LIBRARY_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/prompts/library/promptLibraryRowsV1');
  const { createPromptLibraryCatalogBoundary } = await import('@/dev/testkit/harness/promptLibraryCatalogBoundary');
  const {
    PROFILE_RECORD_READ_ROUTE_V1, PROFILE_RECORDS_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1, PROFILE_ROWS_ROUTE_V1,
    ProfileRowMutationV1Schema, ProfileRowMutationResponseV1Schema, ProfileRowReadRequestV1Schema,
  } = await import('@happier-dev/protocol/profiles/profileRecordV1');
  const { PROFILE_TRANSFER_ROUTE_V1 } = await import('@happier-dev/protocol/profiles/profileTransferV1');
  const { TRIAGE_PLUGIN } = await import('../../../../../../../packages/plugins/triage/src/definition');
  const { createTestkitAccountKv } = await import('../../../../../../../packages/plugins/triage/src/settings/testkit/accountKv.test-support');
  const { administerTriageAction } = await import('../../../../../../../packages/plugins/triage/src/actions/actionsCatalog');
  const { parseTriageActions, TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1 } = await import('../../../../../../../packages/plugins/triage/src/settings/actions');
  const installTriage = await prepareSourceDeclaredAccountPluginsForTest([{
    manifest: TRIAGE_PLUGIN.manifest,
    activate: TRIAGE_PLUGIN.activateAccount,
    packageName: '@happier-dev/plugins-triage',
  }]);
  const restoreLayout = mockPageOwnedMenuBrowserLayout();
  let page: Awaited<ReturnType<typeof renderDockedPage>> | undefined;
  let installed: Awaited<ReturnType<typeof installTriage>> | undefined;
  try {
    const label = 'Investigate from this page';
    const prompt = 'Keep these instructions for future investigations';
    const actionId = 'investigate';
    const testCatalog = createTestkitAccountKv();
    const seeded = await administerTriageAction({
      v: 1, kind: 'update', actionId, expectedRevision: 'absent', label, enabled: true, appliesTo: ['other'],
      profileId: null, workspaceMode: 'reference_only', target: { kind: 'agent', promptInvocationId: null, delivery: 'compose' },
    }, { catalog: testCatalog.catalog(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1), mintActionId: () => actionId });
    expect(seeded.status).toBe('applied');
    const entry = await testCatalog.kv.get(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1);
    if (!entry) throw new Error('Expected a seeded Triage Action');
    const serverIdentityId = 'srv_page_owned_save';
    const httpAnswers: Record<string, import('@/dev/testkit/harness/homeGovernanceHarness').HomeDomainAnswer> = {};
    answerSourceDeclaredAccountPluginForHome({ answer(_serverId, path, answer) {
      httpAnswers[path] = answer;
    } }, serverIdentityId, TRIAGE_PLUGIN.manifest.id);
    const path = `/v1/account/plugin-storage/${encodeURIComponent(TRIAGE_PLUGIN.manifest.id)}`;
    let revision = 1;
    let row = PluginAccountStorageRowV1Schema.parse({ v: 1, values: { [TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1]: entry } });
    httpAnswers[`GET ${path}`] = { select: () => ({ body: PluginAccountStorageReadResponseV1Schema.parse({
      status: 'present', revision, content: { t: 'plain', v: row },
    }) }) };
    httpAnswers[`POST ${path}`] = { select: body => {
      const mutation = PluginAccountStorageMutationRequestV1Schema.parse(body);
      if (mutation.content?.t !== 'plain') throw new Error('Expected a plain catalog mutation');
      expect(mutation.expectedRevision).toBe(revision);
      row = mutation.content.v;
      return { body: PluginAccountStorageMutationResponseV1Schema.parse({ status: 'updated', revision: ++revision }) };
    } };
    let profile: ReturnType<typeof ProfileRowMutationV1Schema.parse>['content'] = null;
    httpAnswers[`GET ${PROFILE_ROWS_ROUTE_V1}`] = { select: () => ({ body: {
      status: 'listed', rows: profile?.t === 'plain' ? [{ id: profile.v.id, revision: 1, content: profile }] : [],
      nextCursor: null, complete: true, referenceGuardRevision: profile ? 1 : 'absent',
      transferControl: { status: 'absent' }, diagnostics: [],
    } }) };
    httpAnswers[`GET ${PROFILE_REFERENCE_GUARD_ROUTE_V1}`] = { select: () => ({ body: {
      status: 'ready', revision: profile ? 1 : 'absent',
    } }) };
    const transferControl = { status: 'absent' } as const;
    httpAnswers[`GET ${PROFILE_TRANSFER_ROUTE_V1}`] = { body: transferControl };
    httpAnswers[`POST ${PROFILE_RECORD_READ_ROUTE_V1}`] = { select: body => {
      const { id } = ProfileRowReadRequestV1Schema.parse(body);
      return { body: { row: profile?.t === 'plain' && profile.v.id === id
        ? { status: 'present', revision: 1, content: profile } : { status: 'absent' }, transferControl } };
    } };
    httpAnswers[`POST ${PROFILE_RECORDS_ROUTE_V1}`] = { select: body => {
      const mutation = ProfileRowMutationV1Schema.parse(body);
      if (profile || mutation.content?.t !== 'plain') throw new Error('Expected to create a plain Profile');
      profile = mutation.content;
      return { body: ProfileRowMutationResponseV1Schema.parse({ status: 'updated', revision: 1, cursor: 1, referenceGuardRevision: 1 }) };
    } };
    const shortcuts = createPromptLibraryCatalogBoundary();
    const shortcutRowPath = `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/invocations`;
    for (const [method, path] of [['GET', PROMPT_LIBRARY_ROWS_ROUTE_V1], ['GET', shortcutRowPath], ['POST', shortcutRowPath]] as const) {
      httpAnswers[`${method} ${path}`] = { select: async input => {
        const response = await shortcuts.handle(path, { method, ...(method === 'POST' ? { body: JSON.stringify(input) } : {}) });
        if (!response) throw new Error(`Unanswered prompt catalog request ${method} ${path}`);
        return { status: response.status, body: await response.json() };
      } };
    }
    page = await renderDockedPage(null, {
      accountId: 'page-owned-defaults',
      currentAccount: true,
      serverIdentityId,
      machines: [],
      features: createRootLayoutFeaturesResponse({
        features: { plugins: { enabled: true, ui: { enabled: true, hostedWeb: { enabled: false }, reactNativeBundles: { enabled: true } } } },
        capabilities: { serverIdentity: { serverIdentityId } },
      }),
      httpAnswers,
    });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the mounted Account');
    const { serverId } = lifetime.scope;
    installed = await installTriage({ accountLifetime: lifetime, publishProjection: true });
    const readDraft = await openPageOwnedMenuTestDraft({
      prompt,
      actionDefault: { pluginId: TRIAGE_PLUGIN.manifest.id, configuredActionId: actionId, label, launchMode: 'review' },
    });
    expect(findPageOwnedMenuTestElement('new-session-action-default-open')).toBeNull();
    await pressPageOwnedMenuTestElement('agent-input-action-menu-button');
    await pressPageOwnedMenuTestElement('new-session-action-default-menu');
    await pressPageOwnedMenuTestElement('new-session-action-default-open');
    expect(findPageOwnedMenuTestElement('new-session-action-default-save')).toBeNull();
    expect(revision).toBe(1);

    await pressPageOwnedMenuTestElement('agent-input-action-menu-button');
    await pressPageOwnedMenuTestElement('new-session-action-default-menu');
    await pressPageOwnedMenuTestElement('new-session-action-default-save');
    await vi.waitFor(() => {
      expect(findPageOwnedMenuTestElement('new-session-action-default-feedback')?.textContent).toBe(t('newSession.actionDefault.saved'));
      const entry = row.values[TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1];
      if (!entry || !('value' in entry)) throw new Error('Expected the saved Triage catalog');
      const action = parseTriageActions(entry.value).value.actions.find(action => action.actionId === actionId);
      expect(action?.label).toBe(label);
      if (!action?.savedDefaults) throw new Error('Expected the saved default references');
      expect(profile?.t === 'plain' ? profile.v.id : null).toBe(action.savedDefaults.profileId);
      const invocations = shortcuts.read('invocations');
      if (invocations.key !== 'invocations') throw new Error('Expected the saved shortcut catalog');
      expect(invocations.value.entries.find(entry => entry.id === action.savedDefaults?.promptInvocationId)?.target)
        .toEqual({ kind: 'doc', artifactId: action.savedDefaults.promptDocumentId });
      const body = account.home.artifacts(serverId).readPlainBody(action.savedDefaults.promptDocumentId);
      if (!body) throw new Error('Expected the saved instructions');
      expect(PromptDocBodyV1Schema.parse(JSON.parse(body)).markdown).toBe(prompt);
    });
    expect(findPageOwnedMenuTestElement('new-session-action-default-save')).toBeNull();
    expect(readDraft()?.input).toBe(prompt);
  } finally {
    await page?.close();
    await installed?.dispose();
    restoreLayout();
  }
});

it('lets a scrolling page under the open dock scroll its last row clear of the docked stack, and gives it back on fold and on close', async () => {
  await account.restore({
    settings: { newSessionPresentationModeV1: 'docked', glassPreset: 'solid' },
  });
  const offsetHeight = vi
    .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
    .mockImplementation(function (this: HTMLElement) {
      return this.dataset.testid === 'new-session-docked-host' ? DOCK_HEIGHT : 0;
    });
  const host = document.createElement('div');
  host.style.cssText = `display: flex; flex-direction: column; width: 1440px; height: ${WINDOW_HEIGHT}px;`;
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await React.act(async () =>
      root.render(
        <NavigationContext.Provider value={createNavigationPropMock() as unknown as React.ContextType<typeof NavigationContext>}>
          <HeaderHeightContext.Provider value={0}>
            <KeyboardShortcutProvider handlers={{}}>
              <NewSessionShellHostProvider>
                <SessionCockpitChromeRegistryProvider>
                  <NewSessionDockedHost>
                    <HomeLikePage />
                  </NewSessionDockedHost>
                </SessionCockpitChromeRegistryProvider>
              </NewSessionShellHostProvider>
            </KeyboardShortcutProvider>
          </HeaderHeightContext.Provider>
        </NavigationContext.Provider>,
      ),
    );
    const closedPadding = bottomPadding(host);

    await React.act(async () =>
      host.querySelector<HTMLElement>('[data-testid="open-dock"]')!.click(),
    );
    await vi.waitFor(() =>
      expect(
        host.querySelector('[data-testid="new-session-docked-host"]'),
      ).not.toBeNull(),
    );
    // The page keeps room after its last row for the whole docked stack above its seat.
    await vi.waitFor(() =>
      expect(bottomPadding(host)).toBeGreaterThanOrEqual(DOCK_HEIGHT),
    );

    // Folded to its pill, the kept card covers nothing; opened again, it takes its room back.
    // The card goes in two steps: it stops being active, plays its exit, then folds.
    await React.act(async () => shell!.beginLeaving());
    await React.act(async () => shell!.collapse());
    await vi.waitFor(() => expect(bottomPadding(host)).toBe(closedPadding));
    await React.act(async () =>
      host.querySelector<HTMLElement>('[data-testid="open-dock"]')!.click(),
    );
    await vi.waitFor(() =>
      expect(bottomPadding(host)).toBeGreaterThanOrEqual(DOCK_HEIGHT),
    );

    await React.act(async () => shell!.close());
    await vi.waitFor(() => expect(bottomPadding(host)).toBe(closedPadding));
  } finally {
    await React.act(async () => root.unmount());
    host.remove();
    offsetHeight.mockRestore();
    shell = null;
  }
});

async function renderDockedPage(page: React.ReactNode, options?: Parameters<typeof account.restore>[0]) {
  const scope = await account.restore({
    ...options,
    settings: { newSessionPresentationModeV1: 'docked', glassPreset: 'solid', ...options?.settings },
  });
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const render = (body: React.ReactNode) => React.act(async () => root.render(
    <NavigationContext.Provider value={createNavigationPropMock() as unknown as React.ContextType<typeof NavigationContext>}>
      <HeaderHeightContext.Provider value={0}>
        <KeyboardShortcutProvider handlers={{}}>
          <NewSessionShellHostProvider>
            <SessionCockpitChromeRegistryProvider>
              <NewSessionDockedHost><HomeLikePage />{body}</NewSessionDockedHost>
            </SessionCockpitChromeRegistryProvider>
          </NewSessionShellHostProvider>
        </KeyboardShortcutProvider>
      </HeaderHeightContext.Provider>
    </NavigationContext.Provider>,
  ));
  await render(page);
  return { host, render, scope, close: async () => {
    await React.act(async () => root.unmount());
    host.remove();
    shell = null;
  } };
}

it('keeps the frost of the open dock off the bottom bar the page shows above it', async () => {
  // VC p298 (repo-dev, 390 and 1440): New App's footer cleared the card but stood in the card's 240 px frost,
  // so Continue read as a blurred smudge.
  const page = await renderDockedPage(null);
  try {
    await React.act(async () => page.host.querySelector<HTMLElement>('[data-testid="open-dock"]')!.click());
    const bandTop = () => Number.parseFloat(
      page.host.querySelector<HTMLElement>('[data-testid="new-session-docked-band"]')!.style.top);
    await vi.waitFor(() => expect(page.host.querySelector('[data-testid="new-session-docked-band"]')).not.toBeNull());
    const tops = [bandTop()];
    await page.render(<PagePinnedBar testID="page-bar"><Text>Continue</Text></PagePinnedBar>);
    tops.push(bandTop());
    await page.render(null);
    tops.push(bandTop());
    // Over a page that scrolls to its end the frost dissolves upward past the dock; under a page's own bar it starts at
    // the dock's top edge, where that bar ends.
    expect(tops.map(Math.sign)).toEqual([-1, 0, -1]);
  } finally {
    await page.close();
  }
});

it('lets the last row scroll clear of the dock and its frost, and holds that room while the page is scrolled into it', async () => {
  const heights: Record<string, number> = { 'new-session-docked-host': DOCK_HEIGHT, 'home-page': 700 };
  const offsetHeight = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return heights[this.dataset.testid ?? ''] ?? 0;
  });
  const page = await renderDockedPage(null);
  const scroller = page.host.querySelector<HTMLElement>('[data-testid="home-page"]')!;
  Object.defineProperty(scroller, 'scrollHeight', { value: 1_600 });
  const scrollTo = async (top: number) => {
    scroller.scrollTop = top;
    // The web scroller reports the end of a scroll a moment after its last event.
    await React.act(async () => {
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
      await new Promise(resolve => setTimeout(resolve, 200));
    });
  };
  try {
    const closed = bottomPadding(page.host);
    await React.act(async () => page.host.querySelector<HTMLElement>('[data-testid="open-dock"]')!.click());
    await vi.waitFor(() => expect(bottomPadding(page.host)).toBeGreaterThan(DOCK_HEIGHT));
    const frost = -Number.parseFloat(page.host.querySelector<HTMLElement>('[data-testid="new-session-docked-band"]')!.style.top);
    expect(bottomPadding(page.host) - closed).toBeGreaterThanOrEqual(DOCK_HEIGHT + frost);
    // At the page's end, closing the card leaves the rows where they are; the room goes once the page is scrolled up.
    const open = bottomPadding(page.host);
    await scrollTo(900);
    await React.act(async () => shell!.close());
    expect(bottomPadding(page.host)).toBe(open);
    await scrollTo(100);
    expect(bottomPadding(page.host)).toBe(closed);
  } finally {
    await page.close();
    offsetHeight.mockRestore();
  }
});

it('keeps the dock clearance and scroll room in the column that opened it', async () => {
  const offsetHeight = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.dataset.testid === 'new-session-docked-host' ? DOCK_HEIGHT : 0;
  });
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.dataset.testid === 'multi-pane-main-column') return new DOMRect(0, 0, 800, WINDOW_HEIGHT);
    if (this.dataset.testid === 'multi-pane-details-docked') return new DOMRect(800, 0, 640, WINDOW_HEIGHT);
    return originalRect.call(this);
  });
  function Column({ name }: Readonly<{ name: string }>) {
    const open = useOpenNewSession();
    const pageBody = <>
      <FloatingChromeClearedFrame testID={`${name}-frame`}><Text>Page footer</Text></FloatingChromeClearedFrame>
      <ItemList testID={`${name}-rows`}><Text>Last row</Text></ItemList>
    </>;
    return <>
      <button type="button" data-testid={`${name}-start`} onClick={event => open({ opener: event.currentTarget })}>
        Start
      </button>
      {name === 'discussion' ? <RetainedPresentationSlotBinder
        slotId="discussion"
        enabled
        windowGeometry={{ x: 0, y: 0, width: 800, height: WINDOW_HEIGHT }}
      >{pageBody}</RetainedPresentationSlotBinder> : pageBody}
    </>;
  }
  const noop = () => {};
  const page = await renderDockedPage(<RetainedPresentationSlotsProvider><MultiPaneHost
    layout={{ kind: 'twoPane', main: 'docked', details: 'docked', right: 'hidden' }}
    main={<Column name="discussion" />} detailsPane={<Column name="task" />} rightPane={null}
    detailsDockWidthPx={640} rightDockWidthPx={0} onCloseDetails={noop} onCloseRight={noop}
    onCommitDetailsDockWidthPx={noop} onCommitRightDockWidthPx={noop}
  /></RetainedPresentationSlotsProvider>);
  const find = (id: string) => page.host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
  const room = (name: string) => [
    Number.parseFloat(find(`${name}-frame`).style.paddingBottom || '0'),
    Number.parseFloat((find(`${name}-rows`).firstElementChild as HTMLElement).style.paddingBottom || '0'),
  ];
  try {
    expect(find('browser-presentation-portal-slot-discussion').contains(find('discussion-frame'))).toBe(true);
    const discussionBefore = room('discussion');
    const taskBefore = room('task');
    await React.act(async () => find('task-start').click());
    await vi.waitFor(() => {
      const [frame, list] = room('task');
      expect(frame - taskBefore[0]).toBeGreaterThanOrEqual(DOCK_HEIGHT);
      expect(list - taskBefore[1]).toBeGreaterThan(frame - taskBefore[0]);
    });
    expect(room('discussion')).toEqual(discussionBefore);

    await React.act(async () => shell!.close());
    expect(room('task')).toEqual(taskBefore);
    await React.act(async () => find('discussion-start').click());
    await vi.waitFor(() => expect(room('discussion')[0] - discussionBefore[0]).toBeGreaterThanOrEqual(DOCK_HEIGHT));
    expect(room('task')).toEqual(taskBefore);
  } finally {
    await page.close();
    rect.mockRestore();
    offsetHeight.mockRestore();
  }
});

it.each([390, 1440])('gives the page-owned composer the bottom only at %ipx and restores the same footer on close', async (width) => {
  dimensions.width = width;
  dimensions.pathname = '/first-task';
  const PageHead = () => <p data-testid="page-head">{usePageFieldOpen() ? 'field open' : 'page acts'}</p>;
  const footer = <PagePinnedBar testID="page-owned-bar"><button type="button">Continue</button><PageHead /></PagePinnedBar>;
  const viewport = vi.spyOn(Dimensions, 'get').mockImplementation(() => ({
    width, height: WINDOW_HEIGHT, scale: 1, fontScale: 1,
  }));
  let page: Awaited<ReturnType<typeof renderDockedPage>> | undefined;
  try {
    page = await renderDockedPage(footer);
    const dock = page;
    const head = () => dock.host.querySelector('[data-testid="page-head"]')?.textContent;
    expect(head()).toBe('page acts');
    const bar = dock.host.querySelector<HTMLElement>('[data-testid="page-owned-bar"]')!;
    await React.act(async () => { expect(interceptNewSessionEntry('/new?draftId=page-owned-test', null, true)).toBe(true); });
    await vi.waitFor(() => expect(dock.host.querySelector('[data-testid="new-session-docked-host"]')).not.toBeNull());
    expect(dock.host.querySelector('[data-testid="page-owned-bar"]')).toBe(bar);
    expect(head()).toBe('field open');
    expect(getComputedStyle(bar).display === 'none').toBe(width === 390);
    expect(bar.getAttribute('aria-hidden') === 'true').toBe(width === 390);
    if (width === 390) {
      dimensions.pathname = '/other';
      await page.render(<PagePinnedBar testID="another-page-bar"><button type="button">Other</button></PagePinnedBar>);
      expect(getComputedStyle(dock.host.querySelector('[data-testid="another-page-bar"]')!).display).not.toBe('none');
      dimensions.pathname = '/first-task';
      await page.render(footer);
      expect(getComputedStyle(bar).display).toBe('none');
    }
    const dismiss = dock.host.querySelector<HTMLElement>('[data-testid="new-session-composer-close"]');
    const send = dock.host.querySelector('[data-testid="new-session-composer-send"]');
    expect(dismiss?.closest('[data-testid="agent-input-composer"]')).not.toBeNull();
    expect(dismiss!.compareDocumentPosition(send!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await React.act(async () => dismiss!.click());
    await vi.waitFor(() => expect(getComputedStyle(bar).display).not.toBe('none'));
    expect(bar.getAttribute('aria-hidden')).not.toBe('true');
    await vi.waitFor(() => expect(head()).toBe('page acts'));
    if (width === 390) {
      await React.act(async () => { expect(interceptNewSessionEntry('/new?draftId=page-owned-test', null, true)).toBe(true); });
      expect(getComputedStyle(bar).display).toBe('none');
      await React.act(async () => shell!.beginLeaving());
      await React.act(async () => shell!.collapse());
      expect(getComputedStyle(bar).display).not.toBe('none');
    }
  } finally {
    await page?.close();
    viewport.mockRestore();
    dimensions.width = 1440;
    dimensions.pathname = '/';
  }
});


it.each([false, true, 'needs model'] as const)('restores the originating phone footer only when Send hands off the draft (accepted=%s)', async (outcome) => {
  const accepted = outcome === true;
  const [{ createProviderSettingsHarness, installProviderSettingsRpcBoundary, installBundledProviderDeclarationsRpcBoundary },
    { createExistingSessionDirectoryPreflightResult, createPlainSessionByIdResponseFixture, createSessionFixture },
    { RPC_METHODS }, { socketRpcCodec },
    { SessionSpawnNewResultV1Schema }, { openOrdinaryNewSessionSeed },
    { SESSION_SPAWN_NEW_ACTION_ID_V1 }] = await Promise.all([
    import('@/dev/testkit/harness/providerSettingsHarness'),
    import('@/dev/testkit/fixtures/sessionFixtures'),
    import('@happier-dev/protocol/rpc'),
    import('@happier-dev/sync-client/rpc/socketRpcCodec'),
    import('@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1'),
    import('../newSessionSeedNavigation'),
    import('@happier-dev/protocol/actions/actionIds'),
  ]);
  const rpc = createProviderSettingsHarness();
  installProviderSettingsRpcBoundary(rpc);
  installBundledProviderDeclarationsRpcBoundary(rpc);
  const machine = rpc.state.machines[0]!;
  const sessionId = 'page-owned-created-session';
  const prompt = 'Keep this Task draft when the start is refused';
  const spawn = vi.fn<(input: unknown) => void>();
  const onPhone = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: WINDOW_HEIGHT, scale: 1, fontScale: 1 });
  dimensions.width = 390;
  dimensions.pathname = '/first-task';
  const footer = <PagePinnedBar testID="page-owned-bar"><button type="button">Continue</button></PagePinnedBar>;
  let page: Awaited<ReturnType<typeof renderDockedPage>> | undefined;
  try {
    page = await renderDockedPage(footer, {
      machines: [machine],
      waivedActions: [SESSION_SPAWN_NEW_ACTION_ID_V1],
      httpAnswers: {
        [`/v2/sessions/${sessionId}`]: { body: createPlainSessionByIdResponseFixture(createSessionFixture({ id: sessionId })) },
      },
      captureSocket(socket) {
        const ordinaryReply = socket.emitWithAck;
        socket.emitWithAck = async (event: string, payload: unknown) => {
          if (event !== 'rpc-call' || !payload || typeof payload !== 'object'
            || !('method' in payload) || typeof payload.method !== 'string' || !('params' in payload)) {
            return ordinaryReply.call(socket, event, payload);
          }
          const method = payload.method.slice(payload.method.indexOf(':') + 1);
          if (method !== RPC_METHODS.SESSION_SPAWN_NEW && method !== RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) {
            return ordinaryReply.call(socket, event, payload);
          }
          const content = { mode: 'plain' as const };
          const request = await socketRpcCodec.decodeRequestParams(content, payload.params, payload.method);
          if (method === RPC_METHODS.SESSION_SPAWN_NEW) spawn(request.params);
          const result = method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT
            ? createExistingSessionDirectoryPreflightResult(request.params)
            : SessionSpawnNewResultV1Schema.parse(accepted ? {
              type: 'success', disposition: 'created', sessionId,
              executionTarget: { serverId: account.serverId, machineId: machine.id },
              organizationPlacement: { folderId: null, tagIds: [] },
              initialInput: { status: 'accepted', localId: 'page-owned-input' },
            } : outcome === 'needs model' ? { type: 'error', code: 'spawn_failed', retryable: true, launchError: {
              kind: 'launch_error', code: 'team_credential_model_selection_required', message: 'Choose a Team model before starting this session.',
            } } : { type: 'error', code: 'permission_denied', retryable: false });
          return { ok: true, result: await socketRpcCodec.encodeResponse(content, result, request.callId) };
        };
      },
    });
    const dock = page;
    const find = (id: string) => dock.host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
    await React.act(async () => {
      const result = await openOrdinaryNewSessionSeed({
        seed: { prompt, placement: { kind: 'exactTarget', serverId: dock.scope.serverId, machineId: machine.id, directory: '/Users/tester' } },
        scope: dock.scope, isCurrent: () => true, pageOwned: true,
      });
      expect(result.kind).toBe('opened');
    });
    const bar = find('page-owned-bar');
    const send = () => find('new-session-composer-send');
    const composer = () => find('new-session-composer-input');
    await vi.waitFor(() => {
      expect(composer()?.textContent).toBe(prompt);
      expect(getComputedStyle(bar).display).toBe('none');
      expect(send()?.getAttribute('aria-disabled')).not.toBe('true');
    });
    await React.act(async () => send().click());
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledWith(expect.objectContaining({
      initialInput: expect.objectContaining({ text: prompt }),
    })));
    if (accepted) {
      await vi.waitFor(() => expect(getComputedStyle(bar).display).not.toBe('none'));
      expect(bar.getAttribute('aria-hidden')).not.toBe('true');
      // The page shows the Session that started; the field doesn't stay behind with another draft.
      await vi.waitFor(() => expect(shell!.interactive).toBe(false));
    } else {
      await vi.waitFor(() => {
        expect(find('new-session-start-failure-details')).toBeTruthy();
        expect(send()?.getAttribute('aria-disabled')).not.toBe('true');
      });
      expect(composer().textContent).toBe(prompt);
      expect(getComputedStyle(bar).display).toBe('none');
      expect(bar.getAttribute('aria-hidden')).toBe('true');
      // Trying again can't answer "choose a model"; the line leads to the models instead.
      expect(find('new-session-start-failure-retry')).toBeFalsy();
      expect(Boolean(find('new-session-start-failure-choose-model'))).toBe(outcome === 'needs model');
      if (outcome === 'needs model') {
        await React.act(async () => find('new-session-start-failure-choose-model').click());
        await vi.waitFor(() => expect(document.querySelector('[data-testid^="model-picker"], [data-testid*="model-picker"]')).toBeTruthy());
      }
    }
  } finally {
    await page?.close();
    dimensions.width = 1440;
    dimensions.pathname = '/';
    onPhone.mockRestore();
  }
});

const pageOwnedMenuTestLayout = {
  width: 1440,
  height: WINDOW_HEIGHT,
  scale: 1,
  fontScale: 1,
};

function mockPageOwnedMenuBrowserLayout() {
  const size = vi.spyOn(Dimensions, 'get').mockReturnValue(pageOwnedMenuTestLayout);
  const originalMeasure = HTMLElement.prototype.getBoundingClientRect;
  const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.dataset.testid === 'agent-input-action-menu-button') return new DOMRect(800, 700, 40, 40);
    return originalMeasure.call(this);
  });
  return () => {
    measure.mockRestore();
    size.mockRestore();
  };
}

function findPageOwnedMenuTestElement(testId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

async function pressPageOwnedMenuTestElement(testId: string) {
  const element = await vi.waitFor(() => {
    const matched = findPageOwnedMenuTestElement(testId);
    if (!matched) throw new Error(`Expected rendered control ${testId}`);
    return matched;
  });
  await React.act(async () => element.click());
}

async function openPageOwnedMenuTestDraft(payload: { prompt?: string; taskComposer?: 'question';
  pageOwned?: { title: string; detail?: string; placeholder?: string; placeOpen?: true }; actionDefault?: {
  pluginId: string; configuredActionId: string; label: string; launchMode: 'review' | 'start';
} }) {
  const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
  const { createPluginOpenNewSessionHandler } = await import('@/components/plugins/surfaces/pluginOpenNewSessionHostApi');
  const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
  const lifetime = captureActiveServerAccountScopeLifetime();
  if (!lifetime) throw new Error('Expected the mounted Account');
  const openNewSession = createPluginOpenNewSessionHandler({
    pluginId: payload.actionDefault?.pluginId ?? 'happier.triage',
    contributionLocalId: 'page-owned-composer-test',
    accountLifetime: lifetime,
    isCurrent: lifetime.isCurrent,
    executeSelectedOperation: async () => { throw new Error('No workspace preparation is requested'); },
  });
  await React.act(async () => {
    expect(await openNewSession({ pageOwned: true, ...payload })).toBeNull();
  });
  const draftId = shell?.host.params.draftId;
  if (typeof draftId !== 'string') throw new Error('Expected the dock to own the seeded draft');
  return () => readNewSessionDraftFromRepository({ scope: lifetime.scope, draftId });
}

it.each([1440, 390])('says over the message what a page\'s own field is for, and closes from there at width %i', async (width) => {
  const { ModalProvider } = await import('@/modal/ModalProvider');
  const restoreLayout = mockPageOwnedMenuBrowserLayout();
  dimensions.width = width;
  let page: Awaited<ReturnType<typeof renderDockedPage>> | undefined;
  try {
    page = await renderDockedPage(<ModalProvider>{null}</ModalProvider>);
    await openPageOwnedMenuTestDraft({ taskComposer: 'question',
      pageOwned: { title: 'Fix #7', detail: 'Becomes your work', placeholder: 'What should be done?' } });
    const head = await vi.waitFor(() => {
      const found = findPageOwnedMenuTestElement('new-session-page-field-head');
      if (!found) throw new Error('Expected the head of the page field');
      return found;
    });
    expect(head.textContent).toContain('Fix #7');
    expect(head.textContent).toContain('Becomes your work');
    expect(document.body.innerHTML).toContain('What should be done?');
    const closers = document.querySelectorAll<HTMLElement>('[data-testid="new-session-composer-close"]');
    expect(closers).toHaveLength(1);
    expect(head.contains(closers[0]!)).toBe(true);
    await React.act(async () => closers[0]!.click());
    await vi.waitFor(() => expect(shell?.visible).toBe(false));
  } finally {
    await page?.close();
    dimensions.width = 1440;
    restoreLayout();
  }
});

it.each([
  { width: 1440, placeOpen: true }, { width: 390, placeOpen: true }, { width: 1440, placeOpen: undefined },
] as const)('shows the folder beside the computer only while the place is open (width $width, open $placeOpen)', async ({ width, placeOpen }) => {
  const { ModalProvider } = await import('@/modal/ModalProvider');
  const restoreLayout = mockPageOwnedMenuBrowserLayout();
  dimensions.width = width;
  let page: Awaited<ReturnType<typeof renderDockedPage>> | undefined;
  try {
    page = await renderDockedPage(<ModalProvider>{null}</ModalProvider>);
    await openPageOwnedMenuTestDraft({ taskComposer: 'question', pageOwned: { title: 'Fix #7', ...(placeOpen ? { placeOpen } : {}) } });
    await vi.waitFor(() => expect(findPageOwnedMenuTestElement('new-session-page-field-head')).toBeTruthy());
    const folder = () => document.querySelector('[data-testid="agent-input-path-chip"]');
    if (placeOpen) await vi.waitFor(() => expect(folder()).toBeTruthy());
    else expect(folder()).toBeNull();
  } finally {
    await page?.close();
    dimensions.width = 1440;
    restoreLayout();
  }
});

it.each([
  { place: 'open', namesake: undefined, name: 'work' },
  { place: 'open', namesake: '/Users/tester/old/work', name: 'shop/work' },
  { place: 'settled', namesake: undefined, name: null },
] as const)('leads with the folder by its name while the place is $place (namesake $namesake)', async ({ place, namesake, name }) => {
  const { createProviderSettingsHarness, installProviderSettingsRpcBoundary, installBundledProviderDeclarationsRpcBoundary } =
    await import('@/dev/testkit/harness/providerSettingsHarness');
  const { applyProjectAccountRowsFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
  const { storage } = await import('@/sync/domains/state/storage');
  const { WorkspaceRefV1Schema } = await import('@happier-dev/protocol/workspaces/workspaceRefV1');
  const { openOrdinaryNewSessionSeed } = await import('../newSessionSeedNavigation');
  const rpc = createProviderSettingsHarness();
  installProviderSettingsRpcBoundary(rpc);
  installBundledProviderDeclarationsRpcBoundary(rpc);
  const machine = rpc.state.machines[0]!;
  const page = await renderDockedPage(null, { machines: [machine] });
  try {
    await React.act(async () => {
      if (namesake) applyProjectAccountRowsFixture(storage, { workspaceRefs: [WorkspaceRefV1Schema.parse({
        id: 'other', serverId: page.scope.serverId, machineId: machine.id, rootPath: namesake, createdAtMs: 1 })] });
      expect((await openOrdinaryNewSessionSeed({
        seed: { prompt: 'Fix this.', placement: { kind: 'exactTarget', serverId: page.scope.serverId, machineId: machine.id, directory: '/Users/tester/shop/work' } },
        scope: page.scope, isCurrent: () => true, pageOwned: { title: 'Fix #7', ...(place === 'open' ? { placeOpen: true } : {}) },
      })).kind).toBe('opened');
    });
    const find = (id: string) => page.host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    await vi.waitFor(() => expect(find('agent-input-machine-chip')).toBeTruthy());
    if (name === null) {
      expect(find('agent-input-path-chip')).toBeNull();
      return;
    }
    await vi.waitFor(() => expect(find('agent-input-path-chip')?.textContent).toBe(name));
    // A screen reader still gets the whole path, and the computer comes right after the folder.
    expect(find('agent-input-path-chip')!.getAttribute('aria-label')).toContain('shop/work');
    const chips = [...page.host.querySelectorAll<HTMLElement>('[data-testid="agent-input-path-chip"], [data-testid="agent-input-machine-chip"]')];
    expect(chips.map(chip => chip.dataset.testid)).toEqual(['agent-input-path-chip', 'agent-input-machine-chip']);
  } finally {
    await page.close();
  }
});

it('cancels and then confirms deleting a page-owned draft from the + menu', async () => {
  const { ModalProvider } = await import('@/modal/ModalProvider');
  const restoreLayout = mockPageOwnedMenuBrowserLayout();
  let page: Awaited<ReturnType<typeof renderDockedPage>> | undefined;
  try {
    page = await renderDockedPage(<ModalProvider>{null}</ModalProvider>);
    const prompt = 'The draft that can be deleted from this page';
    const readDraft = await openPageOwnedMenuTestDraft({ prompt });
    const openConfirmation = async () => {
      await pressPageOwnedMenuTestElement('agent-input-action-menu-button');
      await pressPageOwnedMenuTestElement('new-session-draft-delete-menu');
      await vi.waitFor(() => expect(findPageOwnedMenuTestElement('actions.confirmation-review.decision-approve')).toBeTruthy());
    };

    await openConfirmation();
    expect(readDraft()?.input).toBe(prompt);
    await pressPageOwnedMenuTestElement('actions.confirmation-review.decision-reject');
    await vi.waitFor(() => expect(findPageOwnedMenuTestElement('actions.confirmation-review.decision-approve')).toBeNull());
    expect(readDraft()?.input).toBe(prompt);
    expect(shell?.visible).toBe(true);

    await openConfirmation();
    await pressPageOwnedMenuTestElement('actions.confirmation-review.decision-approve');
    await vi.waitFor(() => {
      expect(readDraft()).toBeNull();
      expect(shell?.visible).toBe(false);
    });
  } finally {
    await page?.close();
    restoreLayout();
  }
});
