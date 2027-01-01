/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installBrowserStorageLockBoundary } from '@/dev/testkit/harness/browserStorageLockBoundary';
import { installPopoverCommonModuleMocks } from '@/components/ui/popover/popoverTestHelpers';

// W5 real-Chromium QA (Lab 4): the quick bar drew ~512 px for six glyphs and +.
// Design D QA (E124): the reaction picker filled the window's height, over the message it reacts to.
const viewport = vi.hoisted(() => ({ width: 1440, height: 900 }));
vi.mock('react-native-reanimated', async () => {
  const { View, ScrollView, Text } = await import('react-native');
  const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
  return createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
});
installPopoverCommonModuleMocks({
  reactNative: async () => ({
    ...(await vi.importActual<typeof import('react-native-web')>(
      'react-native-web',
    )),
    // Physical dimensions are the boundary; placement, portals and motion stay real.
    useWindowDimensions: () => ({ ...viewport, scale: 1, fontScale: 1 }),
    Dimensions: {
      get: () => ({ ...viewport, scale: 1, fontScale: 1 }),
      addEventListener: () => ({ remove: () => {} }),
    },
  }),
});
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const { MessageQuickReactionPopover, MessageReactionPickerPopover, MessageReactorListPopover } =
  await import('./MessageReactionPopovers');
const { CONTENT_SIZED_POPOVER_WIDTH } =
  await import('@/components/ui/popover/Popover');
const { View } = await import('react-native');

let restoreBrowserLocks: (() => void) | undefined;
beforeEach(() => { restoreBrowserLocks = installBrowserStorageLockBoundary(); });
afterEach(() => {
  restoreBrowserLocks?.();
  restoreBrowserLocks = undefined;
  vi.restoreAllMocks();
});

async function renderAt(
  size: Readonly<{ width: number; height: number }>,
  trigger: Readonly<{ x: number; y: number }>,
  popover: (
    anchorRef: React.RefObject<React.ComponentRef<typeof View> | null>,
  ) => React.ReactNode,
) {
  viewport.width = size.width;
  viewport.height = size.height;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    function (this: HTMLElement) {
      if (this.dataset.testid === 'reaction-trigger')
        return new DOMRect(trigger.x, trigger.y, 28, 28);
      return new DOMRect(0, 0, 240, 40);
    },
  );
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  function Harness() {
    const anchor = React.useRef<React.ComponentRef<typeof View>>(null);
    return (
      <>
        <View ref={anchor} testID="reaction-trigger" />
        {popover(anchor)}
      </>
    );
  }
  await act(async () => root.render(<Harness />));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  return {
    container,
    panel: () => document.querySelector<HTMLElement>('[id^="popover-"]'),
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

it('fits the six quick reactions and + and gives the reaction buttons spoken names', async () => {
  const screen = await renderAt(
    { width: 1440, height: 900 },
    { x: 364, y: 196 },
    (anchorRef) => (
      <MessageQuickReactionPopover
        testID="quick"
        open
        anchorRef={anchorRef}
        quickReactions={['👍', '❤️', '😂', '🎉', '👀', '🚀']}
        onClose={() => {}}
        onPick={() => {}}
        onMore={() => {}}
      />
    ),
  );
  try {
    const panel = screen.panel();
    expect(panel).not.toBeNull();
    // A content-sized popover takes no fixed pixel width; its bound is the content-sized ceiling, not the 520 cap.
    expect(panel!.style.width).not.toMatch(/px$/);
    expect(Number.parseFloat(panel!.style.maxWidth)).toBeLessThanOrEqual(
      CONTENT_SIZED_POPOVER_WIDTH.maxPx,
    );
    expect(panel?.querySelector('[data-testid="quick:👍"]')?.getAttribute('aria-label')).toBe('thumbs up');
    expect(panel?.querySelector('[data-testid="quick:❤️"]')?.getAttribute('aria-label')).toBe('red heart');
  } finally {
    await screen.unmount();
  }
});

it.each([
  // The composer picker's frame: a panel at its height cap on desktop, never the window's whole height.
  { name: 'desktop', size: { width: 1440, height: 900 }, trigger: { x: 1100, y: 480 }, sheet: false },
  { name: 'phone', size: { width: 390, height: 844 }, trigger: { x: 346, y: 520 }, sheet: true },
])('opens the reaction picker in the composer picker frame on $name', async ({ size, trigger, sheet }) => {
  const screen = await renderAt(size, trigger, (anchorRef) => (
    <MessageReactionPickerPopover
      testID="react-picker"
      open
      anchorRef={anchorRef}
      onClose={() => {}}
      onPick={() => {}}
    />
  ));
  try {
    const picker = document.querySelector<HTMLElement>('[data-testid="react-picker"]');
    expect(picker).not.toBeNull();
    const height = Number.parseFloat(picker!.parentElement!.style.height);
    expect(height).toBeGreaterThan(0);
    expect(height).toBeLessThanOrEqual(420);
    expect(picker!.closest('[data-testid="popover-phone-sheet"]') !== null).toBe(sheet);
  } finally {
    await screen.unmount();
  }
});

it('shows who reacted in the bottom sheet the reaction picker uses on a phone', async () => {
  const onClose = vi.fn();
  const onToggle = vi.fn();
  const screen = await renderAt({ width: 390, height: 844 }, { x: 60, y: 520 }, (anchorRef) => (
    <MessageReactorListPopover
      testID="reactors"
      open
      anchorRef={anchorRef}
      initialKey={null}
      viewerAccountId="alice"
      pills={[{ key: 'unicode:👍', reaction: { kind: 'unicode', emoji: '👍' }, count: 1, actorIds: ['alice'], mine: true, viewerToken: null }]}
      resolveActor={(accountId) => ({ label: accountId, avatar: { id: accountId, imageUrl: null } })}
      onToggle={onToggle}
      onClose={onClose}
    />
  ));
  try {
    const sheet = document.querySelector<HTMLElement>('[data-testid="popover-phone-sheet"]');
    expect(sheet?.querySelector('[data-testid="reactors:tab:unicode:👍"]')).toBeTruthy();
    await act(async () => { sheet!.querySelector<HTMLElement>('[data-testid="reactors:remove:unicode:👍"]')!.click(); });
    expect(onToggle).toHaveBeenCalledWith({ kind: 'unicode', emoji: '👍' });
    expect(sheet?.closest('[role="dialog"]')?.getAttribute('aria-label')).toBeTruthy();
  } finally {
    await screen.unmount();
  }
});

it('shows Unicode reactor names in reaction order after the viewer', async () => {
  const names: Record<string, string> = { first: 'İpek🚀', second: 'Ayşe Işık' };
  const screen = await renderAt({ width: 1440, height: 900 }, { x: 364, y: 196 }, (anchorRef) => (
    <MessageReactorListPopover
      testID="unicode-reactors" open anchorRef={anchorRef} initialKey={null} viewerAccountId="viewer"
      pills={[{ key: 'unicode:👍', reaction: { kind: 'unicode', emoji: '👍' }, count: 3,
        actorIds: ['first', 'viewer', 'second'], mine: true, viewerToken: null }]}
      resolveActor={id => ({ label: names[id] ?? id, avatar: { id, imageUrl: null } })}
      onClose={() => {}}
    />
  ));
  try {
    const rows = [...screen.panel()!.querySelectorAll('[data-testid^="unicode-reactors:actor:"]')];
    expect(rows.map(row => row.getAttribute('data-testid'))).toEqual([
      'unicode-reactors:actor:viewer', 'unicode-reactors:actor:first', 'unicode-reactors:actor:second',
    ]);
    expect(rows[1]?.textContent).toContain(names.first);
    expect(rows[2]?.textContent).toContain(names.second);
  } finally { await screen.unmount(); }
});

it('shows all remaining reactors when the selected reaction is optimistically removed', async () => {
  const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
  const { useMessageReactionToggle } = await import('./MessageReactions');
  const reply = createDeferred<{ kind: 'succeeded' }>();
  const onClose = vi.fn();
  const reactions = [
    { actorId: 'alice', equalityToken: 'alice-token', reaction: { kind: 'unicode', emoji: '👍' } },
    { actorId: 'bob', equalityToken: 'bob-token', reaction: { kind: 'unicode', emoji: '🎉' } },
    { actorId: 'carol', equalityToken: 'carol-token', reaction: { kind: 'unicode', emoji: '🚀' } },
  ] as const;

  function Reactors({ anchorRef }: { anchorRef: React.RefObject<React.ComponentRef<typeof View> | null> }) {
    const { pills, toggle } = useMessageReactionToggle({
      messageId: 'removed-reaction-message', reactions, viewerAccountId: 'alice', mutate: () => reply.promise,
    });
    return <MessageReactorListPopover
      testID="reactors" open anchorRef={anchorRef} initialKey="unicode:👍" viewerAccountId="alice"
      pills={pills} onToggle={toggle} onClose={onClose}
      resolveActor={(accountId) => ({ label: accountId, avatar: { id: accountId, imageUrl: null } })}
    />;
  }

  const screen = await renderAt({ width: 1440, height: 900 }, { x: 364, y: 196 }, (anchorRef) => (
    <Reactors anchorRef={anchorRef} />
  ));
  const find = (id: string) => screen.panel()?.querySelector<HTMLElement>(`[data-testid="reactors:${id}"]`);
  try {
    expect(find('tab:unicode:👍')?.getAttribute('aria-selected')).toBe('true');
    expect(find('actor:alice')).toBeTruthy();
    expect(find('actor:bob')).toBeNull();

    await act(async () => { find('remove:unicode:👍')!.click(); });
    expect(find('tab:unicode:👍')).toBeNull();
    expect(find('tab:all')?.getAttribute('aria-selected')).toBe('true');
    expect(find('actor:alice')).toBeNull();
    expect(find('actor:bob')).toBeTruthy();
    expect(find('actor:carol')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => { find('tab:unicode:🎉')!.click(); });
    expect(find('tab:unicode:🎉')?.getAttribute('aria-selected')).toBe('true');
    expect(find('actor:bob')).toBeTruthy();
    expect(find('actor:carol')).toBeNull();
  } finally {
    await act(async () => reply.resolve({ kind: 'succeeded' }));
    await screen.unmount();
  }
});

it('hangs who reacted from the near edge of a pill on the right', async () => {
  const screen = await renderAt({ width: 1440, height: 900 }, { x: 1100, y: 196 }, (anchorRef) => (
    <MessageReactorListPopover
      testID="reactors"
      open
      anchorRef={anchorRef}
      initialKey={null}
      viewerAccountId="alice"
      pills={[{ key: 'unicode:👍', reaction: { kind: 'unicode', emoji: '👍' }, count: 1, actorIds: ['bob'], mine: false, viewerToken: null }]}
      resolveActor={(accountId) => ({ label: accountId, avatar: { id: accountId, imageUrl: null } })}
      onClose={() => {}}
    />
  ));
  try {
    const { left, width } = screen.panel()!.style;
    expect(Number.parseFloat(left) + Number.parseFloat(width)).toBe(1128);
  } finally {
    await screen.unmount();
  }
});

it('offers explicit replacement only for the viewer’s own reaction', async () => {
  const onReplace = vi.fn();
  const screen = await renderAt(
    { width: 1440, height: 900 },
    { x: 364, y: 196 },
    (anchorRef) => (
      <MessageReactorListPopover
        testID="reactors"
        open
        anchorRef={anchorRef}
        initialKey={null}
        viewerAccountId="alice"
        pills={[
          { key: 'unicode:👍', reaction: { kind: 'unicode', emoji: '👍' }, count: 1, actorIds: ['alice'], mine: true, viewerToken: 'own-token' },
          { key: 'unicode:🎉', reaction: { kind: 'unicode', emoji: '🎉' }, count: 1, actorIds: ['bob'], mine: false, viewerToken: null },
        ]}
        resolveActor={(accountId) => ({ label: accountId, avatar: { id: accountId, imageUrl: null } })}
        onToggle={() => {}}
        onReplace={onReplace}
        onClose={() => {}}
      />
    ),
  );
  try {
    const own = screen.panel()?.querySelector<HTMLElement>('[data-testid="reactors:replace:unicode:👍"]');
    expect(own).toBeTruthy();
    expect(screen.panel()?.querySelector('[data-testid="reactors:replace:unicode:🎉"]')).toBeNull();
    await act(async () => { own!.click(); });
    expect(onReplace).toHaveBeenCalledWith('own-token');
  } finally {
    await screen.unmount();
  }
});

it('shows resolved pack artwork in the tab and both reactor rows and uses the label for missing artwork', async () => {
  const reaction = { kind: 'pack_asset' as const, packId: 'launch-crew', assetId: 'stamp', version: '2', label: 'launchstamp' };
  const missing = { ...reaction, version: '1', label: 'oldstamp' };
  const image = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const assetProjection = {
    resolveAssetUri: (ref: typeof reaction) => ref.version === reaction.version ? image : null,
  };
  const screen = await renderAt(
    { width: 1440, height: 900 },
    { x: 364, y: 196 },
    (anchorRef) => (
      <MessageReactorListPopover
        testID="reactors"
        open
        anchorRef={anchorRef}
        initialKey={null}
        viewerAccountId="alice"
        pills={[
          { key: 'current-stamp', reaction, count: 2, actorIds: ['alice', 'bob'], mine: true, viewerToken: 'own-token' },
          { key: 'older-stamp', reaction: missing, count: 1, actorIds: ['bob'], mine: false, viewerToken: null },
        ]}
        {...assetProjection}
        resolveActor={(accountId) => ({ label: accountId, avatar: { id: accountId, imageUrl: null } })}
        onToggle={() => {}}
        onClose={() => {}}
      />
    ),
  );
  try {
    const panel = screen.panel();
    const currentTab = panel?.querySelector('[data-testid="reactors:tab:current-stamp"]');
    const ownRow = panel?.querySelector('[data-testid="reactors:actor:alice"]');
    const otherRow = panel?.querySelector('[data-testid="reactors:actor:bob"]');
    const imageLabel = '[alt=":launchstamp:"], [aria-label=":launchstamp:"]';
    expect(currentTab?.querySelector(imageLabel)).toBeTruthy();
    expect(ownRow?.querySelector(imageLabel)).toBeTruthy();
    expect(otherRow?.querySelector(imageLabel)).toBeTruthy();
    expect(otherRow?.textContent).toContain(':oldstamp:');
  } finally {
    await screen.unmount();
  }
});

async function prepareCustomQuickHistory() {
  const { createPlainArtifactHomeFixture } = await import('@/dev/testkit/harness/artifactStoreBoundary');
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const { ASSET_PACK_ARTIFACT_KIND_V1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
  const { useInstalledAssetPacks } = await import('@/components/store/catalog/storeAssetsInstalled');
  const { ExpressionPickerView } = await import('@/components/expressions/ExpressionPicker');
  const { expressionRecentsState } = await import('@/components/expressions/expressionRecents');
  const { serverAccountScopeKeySuffix } = await import('@/sync/domains/scope/serverAccountScope');
  const artifactRequests: string[] = [];
  const fixture = await createPlainArtifactHomeFixture('https://quick-custom.test', {
    currentAccount: true, accountSettingsVersion: 1,
    handleRequest: async path => {
      if (path.startsWith('/v1/artifacts')) artifactRequests.push(path);
      return path === '/v2/account/settings'
        ? Response.json({ content: { t: 'plain', v: {} }, version: 1 }) : null;
    },
  });
  const account = await captureLazyActionAccountContext(fixture.home.id);
  const scope = account.accountLifetime.scope;
  const custom = { kind: 'pack_asset', packId: '11111111-1111-4111-8111-000000013101',
    assetId: 'shipit', version: '3', label: 'shipit' } as const;
  const sticker = { kind: 'pack_asset', packId: '11111111-1111-4111-8111-000000013102',
    assetId: 'dance', version: '3', label: 'dance' } as const;
  const dispose = async () => {
    expressionRecentsState.remove(serverAccountScopeKeySuffix(scope));
    account.dispose();
    await fixture.dispose();
  };
  try {
    // Store adoption creates these same Account Artifacts through createArtifactDocument. The HTTP/CAS
    // boundary stays real above its fixture; no installed collection or member projection is supplied.
    const emojiReceipt = await account.createArtifactDocument({ artifactId: custom.packId,
      header: { kind: ASSET_PACK_ARTIFACT_KIND_V1, title: 'Crew emoji' },
      body: JSON.stringify({ kind: 'asset', itemType: 'emoji', version: custom.version, items: [
        { id: custom.assetId, label: ' shipit ', mediaType: 'image/png', contentBase64: 'AAAA' },
      ] }),
    });
    await account.createArtifactDocument({ artifactId: sticker.packId,
      header: { kind: ASSET_PACK_ARTIFACT_KIND_V1, title: 'Crew stickers' },
      body: JSON.stringify({ kind: 'asset', itemType: 'sticker', version: sticker.version, items: [
        { id: sticker.assetId, label: sticker.label, mediaType: 'image/png', contentBase64: 'AAAA' },
      ] }),
    });
    function Picker(props: Readonly<{ mode: 'compose' | 'react'; onPick: (...args: unknown[]) => void }>) {
      const installedPacks = useInstalledAssetPacks(true);
      const shared = { installedPacks, recentsScope: scope, gifSource: null,
        askBeforeLoadingExternalGifs: false, onAlwaysLoadGifs: () => {},
        onManagePacks: () => {}, onClose: () => {}, onPick: props.onPick };
      return props.mode === 'compose'
        ? <ExpressionPickerView {...shared} mode="compose" />
        : <ExpressionPickerView {...shared} mode="react" />;
    }
    async function pick(mode: 'compose' | 'react', query: string) {
      const onPick = vi.fn();
      const screen = await renderAt({ width: 1440, height: 900 }, { x: 364, y: 196 }, () =>
        <Picker mode={mode} onPick={onPick} />);
      try {
        if (mode === 'compose') {
          const tab = screen.container.querySelector<HTMLElement>('[data-testid="expression-picker-tab:stickers"]');
          expect(tab).toBeTruthy();
          await act(async () => { tab!.click(); });
        }
        const search = screen.container.querySelector<HTMLInputElement>('[data-testid="expression-picker-search"]');
        expect(search).not.toBeNull();
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, query);
          search!.dispatchEvent(new Event('input', { bubbles: true }));
        });
        const label = mode === 'react' ? ':shipit:' : 'dance';
        await vi.waitFor(() => expect(screen.container.querySelector(`[role="button"][aria-label="${label}"]`)).not.toBeNull());
        await act(async () => { screen.container.querySelector<HTMLElement>(`[role="button"][aria-label="${label}"]`)!.click(); });
        if (mode === 'react') expect(onPick).toHaveBeenLastCalledWith(custom);
        else expect(onPick).toHaveBeenLastCalledWith(sticker, 'send');
      } finally { await screen.unmount(); }
    }
    // Both histories come from real picker gestures. A compose-only sticker is deliberately remembered too.
    await pick('compose', 'dance');
    await pick('react', 'shipit');
    return { fixture, account, scope, custom, sticker, emojiReceipt, artifactRequests, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

async function openHostedComposePicker(lifetime: import('@/sync/domains/scope/serverAccountScope').ServerAccountScopeLifetime) {
  const { Modal } = await import('@/modal');
  const { createHostedExpressionHandlers } = await import('@/components/plugins/surfaces/hostedExpressionHandlers');
  const handler = createHostedExpressionHandlers({
    accountLifetime: lifetime,
    isCurrent: () => true,
    readMediaContext: () => ({ accountLifetime: lifetime, readProjection: () => null }),
  });
  const showModal = vi.fn<Parameters<typeof Modal.registerProvider>[0]['showModal']>(() => 'held-hosted');
  const unregister = Modal.registerProvider({
    isRoot: true, showModal, hideModal: () => {}, hideAllModals: () => {}, updateCustomModalProps: () => {},
  });
  const surface = { pluginId: 'happier.design', contributionId: 'design-studio', surfaceId: 'held-studio',
    placement: 'appSurface' as const, platform: 'web' as const, channel: 'internal' as const, resourceScope: [], diagnostics: [] };
  const result = handler.handlers.openExpressionPicker?.({
    version: 1, method: 'openExpressionPicker', requestId: 'held-picker', surface, payload: null,
  }, { activeHostedWebUi: true });
  const config = showModal.mock.calls[0]?.[0];
  if (config?.type !== 'custom') {
    handler.dispose();
    unregister();
    throw new Error(`The active hosted surface did not show its compose picker: ${JSON.stringify(await result)}`);
  }
  const Component = config.component;
  return {
    result,
    render: () => (
      <div data-testid="held-hosted-picker">
        <Component {...config.props} onClose={() => config.onRequestClose?.()} />
      </div>
    ),
    dispose: () => { handler.dispose(); unregister(); },
  };
}

it.each(['reaction', 'hosted compose', 'message composer'] as const)('uses the held Account’s installed expressions and recents in the mounted %s picker after focus changes', async (kind) => {
  const history = await prepareCustomQuickHistory();
  const { createPlainArtifactHomeFixture } = await import('@/dev/testkit/harness/artifactStoreBoundary');
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const { ASSET_PACK_ARTIFACT_KIND_V1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
  const { getStorage } = await import('@/sync/domains/state/storageStore');
  const { readExpressionRecents } = await import('@/components/expressions/expressionRecents');
  const { SessionMessageReactionsStrip } = await import('./SessionMessageReactionsStrip');
  const { readInstalledAssetPacks, readLoadedInstalledAssetPacks } =
    await import('@/components/store/catalog/storeAssetsInstalled');
  const lifetime = history.account.accountLifetime;
  // Positive control: the same canonical reader consumes the real picker fixture's installed Artifact.
  const before = await readInstalledAssetPacks(undefined, undefined, undefined, lifetime);
  expect(before.find(pack => pack.packId === history.custom.packId)?.title).toBe('Crew emoji');
  const bodyReadIds: string[] = [];
  const focused = await createPlainArtifactHomeFixture('https://quick-custom-focused.test', {
    accountId: 'inactive-custom-bob', currentAccount: true, accountSettingsVersion: 1,
    handleRequest: async path => {
      return path === '/v2/account/settings'
        ? Response.json({ content: { t: 'plain', v: {} }, version: 1 }) : null;
    },
    handleExternalRequest: async (url, init) => {
      const target = new URL(url);
      if (target.origin !== 'https://quick-custom.test') return null;
      if (target.pathname === '/v1/artifacts/read' && typeof init?.body === 'string') {
        const input: unknown = JSON.parse(init.body);
        if (input && typeof input === 'object' && 'artifactIds' in input
          && Array.isArray(input.artifactIds) && !('projection' in input)) {
          bodyReadIds.push(...input.artifactIds.filter((id): id is string => typeof id === 'string'));
        }
      }
      if (target.pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
      return await history.fixture.boundary.handle(target.pathname + target.search, init);
    },
  });
  const bob = await captureLazyActionAccountContext(focused.home.id);
  try {
    // Same exact identity, different admitted bytes/label: borrowing focused storage cannot pass accidentally.
    await bob.createArtifactDocument({ artifactId: history.custom.packId,
      header: { kind: ASSET_PACK_ARTIFACT_KIND_V1, title: 'Focused Account emoji' },
      body: JSON.stringify({ kind: 'asset', itemType: 'emoji', version: history.custom.version, items: [
        { id: history.custom.assetId, label: 'focused-only', mediaType: 'image/png', contentBase64: 'Z2lm' },
      ] }),
    });
    expect(getStorage().getState().settingsScope).toEqual(bob.accountLifetime.scope);
    expect(getStorage().getState().artifacts[history.custom.packId]?.body).toContain('focused-only');
    expect(readExpressionRecents(history.scope)).toEqual([history.custom, history.sticker]);
    expect(lifetime.isCurrent()).toBe(true);
    expect(readLoadedInstalledAssetPacks(lifetime).some(pack => pack.title === 'Focused Account emoji')).toBe(false);
    const after = await readInstalledAssetPacks(undefined, undefined, undefined, lifetime);
    expect(after.find(pack => pack.packId === history.custom.packId)?.title).toBe('Crew emoji');
    expect(after.some(pack => pack.title === 'Focused Account emoji')).toBe(false);
    const pick = vi.fn();
    const modal = kind === 'hosted compose' ? await openHostedComposePicker(lifetime) : null;
    const { ExpressionComposerControl } = await import('@/components/expressions/ExpressionComposerControl');
    const composer = kind === 'message composer';
    if (composer) {
      // A composer writing to another Home than the focused one: `:shortcode:` offers that Home's packs too.
      const { getSuggestions } = await import('@/components/autocomplete/suggestions');
      const suggest = async (query: string) => (await getSuggestions(null, query, {
        kinds: ['expression'], accountLifetime: lifetime })).map(row => row.text);
      expect(await suggest(':shipit')).toContain(':shipit:');
      expect(await suggest(':focused-only')).not.toContain(':focused-only:');
    }
    const screen = await renderAt({ width: 1440, height: 900 }, { x: 364, y: 196 }, (anchorRef) => (
      modal ? modal.render() : composer ? (
        <ExpressionComposerControl size={28} accountLifetime={lifetime}
          onInsertText={text => pick({ kind: 'unicode', emoji: text })} onExpressionAttachment={pick} />
      ) : (
        <MessageReactionPickerPopover accountLifetime={lifetime} testID="held-react-picker" open anchorRef={anchorRef}
          onClose={() => {}} onPick={pick} />
      )
    ));
    try {
      const picker = () => document.querySelector<HTMLElement>(modal
        ? '[data-testid="held-hosted-picker"]' : composer ? '[data-testid="agent-input-expression-popover"]'
          : '[data-testid="held-react-picker"]');
      if (composer) await act(async () => { document.querySelector<HTMLElement>('[data-testid="agent-input-expression"]')!.click(); });
      await vi.waitFor(() => expect(picker()).not.toBeNull());
      const search = picker()!.querySelector<HTMLInputElement>('[data-testid="expression-picker-search"]');
      expect(search).not.toBeNull();
      if (modal) {
        expect(picker()!.querySelector('[data-testid="expression-picker-tab:stickers"]'),
          'The held hosted compose picker must offer its installed sticker packs').not.toBeNull();
      }
      async function searchFor(query: string) {
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, query);
          search!.dispatchEvent(new Event('input', { bubbles: true }));
        });
      }
      await searchFor('shipit');
      await vi.waitFor(() => expect(picker()!.querySelector('[role="button"][aria-label=":shipit:"]')).not.toBeNull());
      await searchFor('focused-only');
      expect(picker()!.querySelector('[role="button"][aria-label=":focused-only:"]')).toBeNull();
      expect(bodyReadIds).toContain(history.custom.packId);
      await searchFor('rocket');
      const rocket = () => picker()!.querySelector<HTMLElement>('[data-testid="expression-emoji-🚀"]');
      await vi.waitFor(() => expect(rocket()).not.toBeNull());
      const bobRecents = readExpressionRecents(bob.accountLifetime.scope);
      await act(async () => { rocket()!.click(); });
      const expected = { kind: 'unicode', emoji: '🚀' };
      if (modal) await expect(modal.result).resolves.toEqual(expected);
      else expect(pick).toHaveBeenLastCalledWith(expected);
      expect(readExpressionRecents(history.scope)).toEqual([{ kind: 'unicode', emoji: '🚀' }, history.custom, history.sticker]);
      expect(readExpressionRecents(bob.accountLifetime.scope)).toEqual(bobRecents);
    } finally {
      await screen.unmount();
      modal?.dispose();
    }

    const reopened = await renderAt({ width: 1440, height: 900 }, { x: 364, y: 196 }, (anchorRef) => (
      <SessionMessageReactionsStrip sessionId="held-session" messageId="held-message"
        viewerScope={history.scope} quickReactOpen reactionAnchorRef={anchorRef} onCloseQuickReact={() => {}} />
    ));
    try {
      const shown = () => [...document.querySelectorAll(
        '[data-testid="session-message-quick-react:held-message"] [role="button"]',
      )].map(button => button.textContent || button.getAttribute('aria-label'));
      await vi.waitFor(() => expect(shown().slice(0, 2)).toEqual(['🚀', ':shipit:']));
      expect(shown()).not.toContain(':focused-only:');
      expect(shown()).not.toContain(':dance:');
      expect(getStorage().getState().settingsScope).toEqual(bob.accountLifetime.scope);
    } finally { await reopened.unmount(); }
  } finally {
    bob.dispose();
    await focused.dispose();
    await history.dispose();
  }
});

it('keeps warm installed packs visible when an admitted foreground reader resumes without reacquiring bodies', async () => {
  const history = await prepareCustomQuickHistory();
  const { useInstalledAssetPacks } = await import('@/components/store/catalog/storeAssetsInstalled');
  let firstResumedTitles: string[] | undefined;
  let captureResume = false;
  let setPresented: React.Dispatch<React.SetStateAction<boolean>> | undefined;
  function Probe() {
    const [presented, updatePresented] = React.useState(true);
    setPresented = updatePresented;
    const packs = useInstalledAssetPacks(presented, history.account.accountLifetime);
    if (captureResume && presented) firstResumedTitles ??= packs.map(pack => pack.title);
    return <div data-testid="warm-bound-installed">{packs.length}</div>;
  }
  const screen = await renderAt({ width: 1440, height: 900 }, { x: 364, y: 196 }, () => <Probe />);
  try {
    // The existing Store credential admission resolves after mount; only a settled reader is warm.
    await vi.waitFor(() => expect(screen.container.querySelector('[data-testid="warm-bound-installed"]')?.textContent).toBe('2'));
    await act(async () => setPresented!(false));
    history.artifactRequests.length = 0;
    captureResume = true;
    await act(async () => setPresented!(true));
    expect(firstResumedTitles).toEqual(expect.arrayContaining(['Crew emoji', 'Crew stickers']));
    expect(screen.container.querySelector('[data-testid="warm-bound-installed"]')?.textContent).toBe('2');
    expect(history.artifactRequests).toEqual([]);
  } finally { await screen.unmount(); await history.dispose(); }
});

it('uses a real picker pick when reopening Session quick reactions for the bound Home Account', async () => {
  // The RN-web adapter above is installed before device storage and either real surface import it.
  const { createHomeGovernanceHarness, installHomeGovernanceBoundaries } =
    await import('@/dev/testkit/harness/homeGovernanceHarness');
  const { resolveServerCredentialAccountScope } =
    await import('@/sync/domains/scope/serverCredentialAccountScope');
  const { serverAccountScopeKeySuffix } = await import('@/sync/domains/scope/serverAccountScope');
  const { expressionRecentsState, readExpressionRecents } =
    await import('@/components/expressions/expressionRecents');
  const { ExpressionPickerView } = await import('@/components/expressions/ExpressionPicker');
  const { SessionMessageReactionsStrip } = await import('./SessionMessageReactionsStrip');
  const { SESSION_QUICK_REACTIONS } = await import('@/components/expressions/quickReactions');
  const homes = createHomeGovernanceHarness();
  await homes.reset();
  installHomeGovernanceBoundaries(homes);
  const focusedHome = await homes.addHome({ name: 'Focused quick reactions',
    serverUrl: 'https://quick-focused.test', accountId: 'bob', currentAccount: true });
  const sourceHome = await homes.addHome({ name: 'Source quick reactions',
    serverUrl: 'https://quick-source.test', accountId: 'alice', currentAccount: true, active: false });
  async function boundScope(serverId: string) {
    const result = await resolveServerCredentialAccountScope(serverId);
    if (result.kind !== 'bound') throw new Error('Expected the Home credential fixture to bind');
    return result.scope;
  }
  const alice = await boundScope(sourceHome);
  const bob = await boundScope(focusedHome);
  const openQuick = (scope: typeof alice) => renderAt(
    { width: 1440, height: 900 }, { x: 364, y: 196 },
    anchorRef => <SessionMessageReactionsStrip sessionId="quick-session" messageId="quick-message"
      viewerScope={scope} quickReactOpen reactionAnchorRef={anchorRef} onCloseQuickReact={() => {}} />,
  );
  const shown = (screen: Awaited<ReturnType<typeof renderAt>>) =>
    [...screen.panel()!.querySelectorAll<HTMLElement>('[data-testid^="session-message-quick-react:quick-message:"]')]
      .map(cell => cell.dataset.testid!.slice('session-message-quick-react:quick-message:'.length))
      .filter(id => id !== 'more');
  async function pick(scope: typeof alice, query: string, emoji: string) {
    const onPick = vi.fn();
    const screen = await renderAt({ width: 1440, height: 900 }, { x: 364, y: 196 }, () =>
      <ExpressionPickerView mode="react" recentsScope={scope} gifSource={null}
        askBeforeLoadingExternalGifs={false} onAlwaysLoadGifs={() => {}} onManagePacks={() => {}}
        onClose={() => {}} onPick={onPick} />);
    try {
      const search = screen.container.querySelector<HTMLInputElement>('[data-testid="expression-picker-search"]');
      expect(search).not.toBeNull();
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, query);
        search!.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await vi.waitFor(() => expect(screen.container.querySelector(`[data-testid="expression-emoji-${emoji}"]`)).not.toBeNull());
      await act(async () => {
        screen.container.querySelector<HTMLElement>(`[data-testid="expression-emoji-${emoji}"]`)!.click();
      });
      expect(onPick).toHaveBeenLastCalledWith({ kind: 'unicode', emoji });
      // The control crosses the existing picker -> recordExpressionRecent -> device-storage path.
      expect(readExpressionRecents(scope)).toEqual([{ kind: 'unicode', emoji }]);
    } finally { await screen.unmount(); }
  }
  try {
    const initial = await openQuick(alice);
    try { expect(shown(initial)).toEqual(SESSION_QUICK_REACTIONS); }
    finally { await initial.unmount(); }
    await pick(alice, 'rocket', '🚀');
    await pick(bob, 'red heart', '❤️');
    expect(readExpressionRecents(alice)).toEqual([{ kind: 'unicode', emoji: '🚀' }]);
    const reopened = await openQuick(alice);
    try { expect(shown(reopened)).toEqual(['🚀', '👍', '👎', '❤️', '😂', '🎉']); }
    finally { await reopened.unmount(); }
    const focused = await openQuick(bob);
    try { expect(shown(focused)).toEqual(['❤️', '👍', '👎', '😂', '🎉', '👀']); }
    finally { await focused.unmount(); }
  } finally {
    for (const scope of [alice, bob]) expressionRecentsState.remove(serverAccountScopeKeySuffix(scope));
    await homes.reset();
  }
});

it('shows a picker-produced installed custom recent and drops it from the quick row on uninstall', async () => {
  const history = await prepareCustomQuickHistory();
  const { createUiArtifactAction } = await import('@/sync/ops/actions/artifactActionDeps');
  const { readExpressionRecents } = await import('@/components/expressions/expressionRecents');
  const { SESSION_QUICK_REACTIONS } = await import('@/components/expressions/quickReactions');
  const screen = await renderAt({ width: 1440, height: 900 }, { x: 364, y: 196 }, anchorRef =>
    <MessageQuickReactionPopover testID="quick-uninstall" open anchorRef={anchorRef} quickReactions={SESSION_QUICK_REACTIONS}
      accountLifetime={history.account.accountLifetime} onClose={() => {}} onPick={() => {}} />);
  const shown = () => [...screen.panel()!.querySelectorAll<HTMLElement>('[data-testid^="quick-uninstall:"]')]
    .map(button => button.textContent || button.getAttribute('aria-label'));
  try {
    expect(readExpressionRecents(history.scope)).toEqual([history.custom, history.sticker]);
    await vi.waitFor(() => expect(shown()).toEqual([':shipit:', ...SESSION_QUICK_REACTIONS.slice(0, -1)]));
    // The existing Artifact delete Action removes the Account's installed copy and publishes the change.
    await act(async () => {
      expect(await createUiArtifactAction(history.account)({ actionId: 'artifact.delete',
        input: { artifactId: history.custom.packId, expectedRevision: history.emojiReceipt.revision },
        context: { surface: 'ui', authority: 'present_user' },
      })).toMatchObject({ artifactId: history.custom.packId, deleted: true });
    });
    expect(history.fixture.boundary.read(history.custom.packId)).toBeNull();
    await vi.waitFor(() => expect(shown()).toEqual(SESSION_QUICK_REACTIONS));
    expect(readExpressionRecents(history.scope)).toEqual([history.custom, history.sticker]);
  } finally { await screen.unmount(); await history.dispose(); }
});
