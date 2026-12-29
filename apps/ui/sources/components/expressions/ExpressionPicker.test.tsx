import * as React from 'react';
import { StyleSheet } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createGifMediaSourceFixture } from '@/dev/testkit/fixtures/gifMediaSourceFixture';
import { resolvePluginMediaSources } from '@/components/plugins/mediaSources/resolvePluginMediaSources';
import type { ExpressionInstalledPack } from './expressionCatalog';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
// Render the measured viewport's cells without browser layout in the host renderer.
vi.mock('@legendapp/list/react-native', async () =>
  (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }),
);

const { ExpressionPickerView, buildEmojiRows, buildStickerRows } =
  await import('./ExpressionPicker');
const { searchExpressions } = await import('./expressionCatalog');

const fixtures: Array<() => void> = [];
afterEach(() => {
  fixtures.splice(0).forEach((cleanup) => cleanup());
  standardCleanup();
});

function gifSource(
  options?: Parameters<typeof createGifMediaSourceFixture>[0],
) {
  const fixture = createGifMediaSourceFixture(options);
  fixtures.push(fixture.cleanup);
  const [source] = resolvePluginMediaSources({
    ...fixture.context,
    kind: 'gif',
  });
  return { ...fixture, source: source ?? null };
}

const noop = () => {};

// W97B-4's admitted workload: five installed packs with fifty members each.
// Getters count real catalog/body reads without replacing the search or projection owners.
function measuredPacks(itemType: 'emoji' | 'sticker') {
  let labelReads = 0;
  let bodyReads = 0;
  const packs: ExpressionInstalledPack[] = Array.from({ length: 5 }, (_, packIndex) => ({
    packId: `measured-${packIndex}`,
    title: `Pack ${packIndex}`,
    pack: {
      kind: 'asset', version: '1', itemType,
      items: Array.from({ length: 50 }, (_, index) => ({
        id: `member-${packIndex}-${index}`,
        get label() {
          labelReads++;
          return index === 0 ? 'spaceship' : index < 5 ? `  SHIP-${index}  ` : `other-${index}`;
        },
        mediaType: 'image/png',
        get contentBase64() { bodyReads++; return 'iVBORw0KGgo='; },
      })),
    },
  }));
  return { packs, reset: () => { labelReads = 0; bodyReads = 0; },
    counts: () => ({ labelReads, bodyReads }) };
}
const pack = {
  packId: 'happier-crew',
  title: 'Happier Crew',
  pack: {
    kind: 'asset',
    version: '1.0.0',
    itemType: 'emoji',
    items: [
      {
        id: 'ship',
        label: 'ship',
        mediaType: 'image/png',
        contentBase64: 'iVBORw0KGgo=',
      },
    ],
  },
} satisfies ExpressionInstalledPack;
const stickers = {
  packId: 'crew-stickers',
  title: 'Crew stickers',
  pack: {
    kind: 'asset',
    version: '2.0.0',
    itemType: 'sticker',
    items: [
      {
        id: 'ship-it',
        label: 'Ship it',
        mediaType: 'image/png',
        contentBase64: 'iVBORw0KGgo=',
      },
    ],
  },
} satisfies ExpressionInstalledPack;

function hostTestIds(
  screen: Awaited<ReturnType<typeof renderScreen>>,
): string[] {
  return screen
    .findAll(
      (node) =>
        typeof node.type === 'string' && typeof node.props.testID === 'string',
    )
    .map((node) => node.props.testID as string);
}

describe('ExpressionPicker', () => {
  it('offers GIFs only when a GIF source resolves, and React shows no tabs', async () => {
    const { source } = gifSource();
    expect(source).not.toBeNull();
    const withGifs = await renderScreen(
      <ExpressionPickerView
        recentsScope={null}
        mode="compose"
        onPick={noop}
        onClose={noop}
        gifSource={source}
        askBeforeLoadingExternalGifs
        onAlwaysLoadGifs={noop}
        onManagePacks={noop}
      />,
    );
    expect(withGifs.findByTestId('expression-picker-tab:gifs')).not.toBeNull();
    expect(
      withGifs.findByTestId('expression-picker-tab:stickers'),
    ).not.toBeNull();

    const withoutSource = gifSource({ withSource: false });
    expect(withoutSource.source).toBeNull();
    const noGifs = await renderScreen(
      <ExpressionPickerView
        recentsScope={null}
        mode="compose"
        onPick={noop}
        onClose={noop}
        gifSource={null}
        askBeforeLoadingExternalGifs
        onAlwaysLoadGifs={noop}
        onManagePacks={noop}
      />,
    );
    expect(noGifs.findByTestId('expression-picker-tab:gifs')).toBeNull();
    expect(
      noGifs.findByTestId('expression-picker-tab:stickers'),
    ).not.toBeNull();

    const react = await renderScreen(
      <ExpressionPickerView
        recentsScope={null}
        mode="react"
        onPick={noop}
        onClose={noop}
        gifSource={source}
        askBeforeLoadingExternalGifs
        onAlwaysLoadGifs={noop}
        onManagePacks={noop}
      />,
    );
    expect(
      hostTestIds(react).some((id) => id.startsWith('expression-picker-tab')),
    ).toBe(false);
  });

  it('sends no search and loads no image before GIF consent, then searches once after "Load GIFs"', async () => {
    const { source, execute } = gifSource();
    const alwaysLoad = vi.fn();
    const screen = await renderScreen(
      <ExpressionPickerView
        recentsScope={null}
        mode="compose"
        onPick={noop}
        onClose={noop}
        gifSource={source}
        askBeforeLoadingExternalGifs
        onAlwaysLoadGifs={alwaysLoad}
        onManagePacks={noop}
        initialTab="gifs"
      />,
    );
    await flushHookEffects();
    expect(screen.findByTestId('expression-picker-gif-consent')).not.toBeNull();
    expect(execute).not.toHaveBeenCalled();
    expect(
      screen.findAll(
        (node) =>
          typeof node.props.uri === 'string' &&
          node.props.uri.startsWith('https://'),
      ),
    ).toHaveLength(0);

    await screen.pressByTestIdAsync('expression-picker-gif-load-once');
    await flushHookEffects();
    expect(screen.findByTestId('expression-picker-gif-consent')).toBeNull();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]?.[1]).toMatchObject({
      qualifiedActionId: 'acme.gifs/search',
      input: { kind: 'gif', query: '' },
    });
    expect(alwaysLoad).not.toHaveBeenCalled();
    // The previews are what a person picks from: each one is visible.
    const previews = screen.findAll((node) =>
      typeof node.type === 'string' && node.props.source?.uri?.startsWith('https://media.example/'));
    expect(previews).toHaveLength(2);
    for (const preview of previews)
      expect(StyleSheet.flatten(preview.props.style)?.opacity).not.toBe(0);
    expect(
      screen.findByTestId('expression-picker-gif-attribution'),
    ).not.toBeNull();
  });

  it('retires the prior source results and asks before a replacement provider gets the query', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
      const first = gifSource({ pluginId: 'acme.first-gifs', displayName: 'First GIFs' });
      const replacement = gifSource({ pluginId: 'acme.other-gifs', displayName: 'Other GIFs' });
      expect(first.source?.id).not.toBe(replacement.source?.id);
      const onPick = vi.fn();
      const render = (source: typeof first.source) => (
        <ExpressionPickerView recentsScope={null} mode="compose" onPick={onPick} onClose={noop}
          gifSource={source} askBeforeLoadingExternalGifs onAlwaysLoadGifs={noop}
          onManagePacks={noop} initialTab="gifs" />
      );
      screen = await renderScreen(render(first.source));
      await screen.pressByTestIdAsync('expression-picker-gif-load-once');
      screen.changeTextByTestId('expression-picker-search', 'party');
      await flushHookEffects({ runOnlyPendingTimers: true });
      expect(screen.findByTestId('expression-gif-party-parrot')).not.toBeNull();

      await screen.update(render(replacement.source));
      const staleResult = screen.findByTestId('expression-gif-party-parrot') !== null;
      await flushHookEffects({ runOnlyPendingTimers: true });
      expect({
        staleResult,
        asksForReplacement: screen.findByTestId('expression-picker-gif-consent') !== null,
        searchesWithoutConsent: replacement.execute.mock.calls.length,
      }).toEqual({ staleResult: false, asksForReplacement: true, searchesWithoutConsent: 0 });
      expect(onPick).not.toHaveBeenCalled();

      await screen.pressByTestIdAsync('expression-picker-gif-load-once');
      expect(screen.findByTestId('expression-gif-party-parrot')).toBeNull();
      expect(replacement.execute).not.toHaveBeenCalled();
      await flushHookEffects({ runOnlyPendingTimers: true });
      expect(replacement.execute).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({
        qualifiedActionId: 'acme.other-gifs/search', input: { kind: 'gif', query: 'party' },
      }));
      await screen.pressByTestIdAsync('expression-gif-party-parrot');
      expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ providerId: replacement.sourceId }), 'send');
    } finally {
      await screen?.unmount();
      vi.useRealTimers();
    }
  });

  it('searches once for the completed GIF query during a burst of typing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
      const { source, execute } = gifSource();
      screen = await renderScreen(
        <ExpressionPickerView
          recentsScope={null}
          mode="compose"
          onPick={noop}
          onClose={noop}
          gifSource={source}
          askBeforeLoadingExternalGifs={false}
          onAlwaysLoadGifs={noop}
          onManagePacks={noop}
          initialTab="gifs"
        />,
      );
      await flushHookEffects();
      expect(execute.mock.calls.map(([, request]) => request.input)).toEqual([
        { kind: 'gif', query: '' },
      ]);
      execute.mockClear();

      const query = 'space cat';
      for (let length = 1; length <= query.length; length++) {
        screen.changeTextByTestId('expression-picker-search', query.slice(0, length));
        await flushHookEffects();
      }
      const duringTyping = execute.mock.calls.length;
      await flushHookEffects({ runOnlyPendingTimers: true });
      expect({ duringTyping, searches: execute.mock.calls.map(([, request]) => request.input) }).toEqual({
        duringTyping: 0,
        searches: [{ kind: 'gif', query }],
      });
    } finally {
      await screen?.unmount();
      vi.useRealTimers();
    }
  });

  it('leads from the consent footer to the setting the person chose, without loading anything', async () => {
    const { source, execute } = gifSource();
    const openSettings = vi.fn();
    const screen = await renderScreen(
      <ExpressionPickerView
        recentsScope={null}
        mode="compose"
        onPick={noop}
        onClose={noop}
        gifSource={source}
        askBeforeLoadingExternalGifs
        onAlwaysLoadGifs={noop}
        onManagePacks={noop}
        onOpenGifSettings={openSettings}
        initialTab="gifs"
      />,
    );
    await screen.pressByTestIdAsync('expression-picker-gif-consent-settings');
    await flushHookEffects();
    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(execute).not.toHaveBeenCalled();
  });

  it('"Always load" turns the setting off and searches without asking', async () => {
    const { source, execute } = gifSource();
    const alwaysLoad = vi.fn();
    const screen = await renderScreen(
      <ExpressionPickerView
        recentsScope={null}
        mode="compose"
        onPick={noop}
        onClose={noop}
        gifSource={source}
        askBeforeLoadingExternalGifs
        onAlwaysLoadGifs={alwaysLoad}
        onManagePacks={noop}
        initialTab="gifs"
      />,
    );
    await screen.pressByTestIdAsync('expression-picker-gif-always-load');
    await flushHookEffects();
    expect(alwaysLoad).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('leads to the packs in the Store when no sticker pack is installed', async () => {
    const discover = vi.fn();
    const screen = await renderScreen(
      <ExpressionPickerView
        recentsScope={null}
        mode="compose"
        onPick={noop}
        onClose={noop}
        gifSource={null}
        askBeforeLoadingExternalGifs
        onAlwaysLoadGifs={noop}
        onManagePacks={noop}
        onDiscoverPacks={discover}
        initialTab="stickers"
      />,
    );
    await screen.pressByTestIdAsync('expression-picker-stickers-empty-action');
    expect(discover).toHaveBeenCalledTimes(1);
  });

  it('changes the skin tone from the header and shows people emoji in that tone', async () => {
    const tones: string[] = [];
    const screen = await renderScreen(
      <ExpressionPickerView
        recentsScope={null}
        mode="compose"
        onPick={noop}
        onClose={noop}
        gifSource={null}
        askBeforeLoadingExternalGifs={false}
        onAlwaysLoadGifs={noop}
        onManagePacks={noop}
        skinTone="dark"
        onChangeSkinTone={(tone) => tones.push(tone)}
      />,
    );
    expect(screen.findByTestId('expression-picker-skin-tone:light')).toBeNull();
    await screen.pressByTestIdAsync('expression-picker-skin-tone');
    await screen.pressByTestIdAsync('expression-picker-skin-tone:light');
    expect(tones).toEqual(['light']);
    // Choosing a tone closes the strip again.
    expect(screen.findByTestId('expression-picker-skin-tone:light')).toBeNull();
    // The rows the list renders carry the tone: browsing and search alike, and only on emoji that take a modifier.
    const cellsOf = (rows: ReturnType<typeof buildEmojiRows>['rows']) =>
      rows.flatMap((row) => (row.kind === 'emoji' ? row.cells : []))
        .flatMap((cell) => (cell.kind === 'unicode' ? [cell.emoji] : []));
    const browse = cellsOf(buildEmojiRows('', [], [], 'dark').rows);
    expect(browse).toContain('👋🏿');
    expect(browse).not.toContain('👋');
    expect(browse).toContain('🚀');
    expect(cellsOf(buildEmojiRows('wave', [], [], 'dark').rows)).toContain('👋🏿');
  });

  it('jumps between installed sticker packs from the pack rail, and the dashed + browses packs in the Store', async () => {
    const discover = vi.fn();
    const doodles = {
      packId: 'doodles',
      title: 'Studio Doodles',
      pack: { ...stickers.pack, items: [{ ...stickers.pack.items[0]!, id: 'heart', label: 'Heart' }] },
    } satisfies ExpressionInstalledPack;
    const screen = await renderScreen(
      <ExpressionPickerView
        recentsScope={null}
        mode="compose"
        onPick={noop}
        onClose={noop}
        installedPacks={[stickers, doodles]}
        gifSource={null}
        askBeforeLoadingExternalGifs={false}
        onAlwaysLoadGifs={noop}
        onManagePacks={noop}
        onDiscoverPacks={discover}
        initialTab="stickers"
      />,
    );
    expect(screen.findByTestId('expression-picker-pack:crew-stickers')).not.toBeNull();
    expect(screen.findByTestId('expression-picker-pack:doodles')).not.toBeNull();
    await screen.pressByTestIdAsync('expression-picker-pack-discover');
    expect(discover).toHaveBeenCalledTimes(1);
    const { packRowIndex, rows } = buildStickerRows('', [stickers, doodles], []);
    expect(rows[packRowIndex.get('doodles')!]).toMatchObject({ kind: 'title', key: 'pack:doodles' });
  });
});

describe('expression search', () => {
  it('projects installed pack images once in Emoji and only reads the visible pack kind', async () => {
    const measured = measuredPacks('emoji');
    const hidden = measuredPacks('sticker');
    const { source } = gifSource();
    const screen = await renderScreen(<ExpressionPickerView
      recentsScope={null} mode="compose" onPick={noop} onClose={noop}
      installedPacks={[...measured.packs, ...hidden.packs]} gifSource={source} askBeforeLoadingExternalGifs={false}
      onAlwaysLoadGifs={noop} onManagePacks={noop}
    />);
    expect(screen.findByTestId('expression-picker-emoji-pack:measured-0')).not.toBeNull();
    expect.soft(measured.counts().bodyReads).toBe(250);
    hidden.reset();
    await screen.pressByTestIdAsync('expression-picker-tab:gifs');
    measured.reset();
    screen.changeTextByTestId('expression-picker-search', 'ship');
    await flushHookEffects();
    expect(measured.counts()).toEqual({ labelReads: 0, bodyReads: 0 });
    await screen.pressByTestIdAsync('expression-picker-tab:emoji');
    expect(screen.findByTestId('expression-picker-emoji-pack:measured-0')).not.toBeNull();
    measured.reset();
    screen.changeTextByTestId('expression-picker-search', 'ship');
    await flushHookEffects();
    expect(screen.findByTestId('expression-picker-emoji-pack:measured-0')).toBeNull();
    expect(measured.counts()).toEqual({ labelReads: 250, bodyReads: 25 });
    expect(screen.findByTestId('expression-emoji-measured-0/member-0-1')).not.toBeNull();
    expect.soft(hidden.counts()).toEqual({ labelReads: 0, bodyReads: 0 });

    await screen.pressByTestIdAsync('expression-picker-tab:stickers');
    measured.reset();
    hidden.reset();
    screen.changeTextByTestId('expression-picker-search', 'ship');
    await flushHookEffects();
    expect(measured.counts()).toEqual({ labelReads: 0, bodyReads: 0 });
    expect(hidden.counts()).toEqual({ labelReads: 250, bodyReads: 25 });
    expect(screen.findByTestId('expression-sticker-member-0-1')).not.toBeNull();
  });

  it('projects image bodies only for returned matches, preserving prefix priority and pack order', () => {
    const measured = measuredPacks('emoji');
    const results = searchExpressions(' :ShIp: ', measured.packs, 3);
    expect(results.customEmoji.map(item => [item.ref.packId, item.ref.label, item.uri])).toEqual(
      [1, 2, 3].map(index => ['measured-0', `SHIP-${index}`, 'data:image/png;base64,iVBORw0KGgo=']),
    );
    expect(measured.counts().bodyReads).toBe(3);
    measured.reset();
    expect(searchExpressions('missing', measured.packs, 3).customEmoji).toEqual([]);
    expect(measured.counts().bodyReads).toBe(0);
    const all = searchExpressions('ship', measured.packs, 250).customEmoji;
    expect(all).toHaveLength(25);
    expect(all.slice(-5).map(item => item.ref.packId)).toEqual(
      measured.packs.map(pack => pack.packId),
    );
    expect(all.slice(-5).every(item => item.ref.label === 'spaceship')).toBe(true);
  });

  it('scans installed members once per sticker-search change and keeps accessible picks', async () => {
    const measured = measuredPacks('sticker');
    const onPick = vi.fn();
    const screen = await renderScreen(<ExpressionPickerView
      recentsScope={null} mode="compose" onPick={onPick} onClose={noop}
      installedPacks={measured.packs} gifSource={null} askBeforeLoadingExternalGifs={false}
      onAlwaysLoadGifs={noop} onManagePacks={noop} initialTab="stickers"
    />);
    measured.reset();
    screen.changeTextByTestId('expression-picker-search', 'ship');
    await flushHookEffects();
    expect(measured.counts()).toEqual({ labelReads: 250, bodyReads: 25 });
    expect(screen.findByTestId('expression-sticker-member-0-1')?.props.accessibilityLabel).toBe('SHIP-1');
    await screen.pressByTestIdAsync('expression-sticker-member-0-1');
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ assetId: 'member-0-1', label: 'SHIP-1' }), 'send');
    measured.reset();
    screen.changeTextByTestId('expression-picker-search', 'missing');
    await flushHookEffects();
    expect(measured.counts()).toEqual({ labelReads: 250, bodyReads: 0 });
    expect(screen.findByTestId('expression-sticker-member-0-1')).toBeNull();
  });

  it('orders custom pack emoji, then Unicode, then pack stickers', () => {
    const results = searchExpressions(':shi', [pack, stickers], 10);
    expect(results.customEmoji.map((item) => item.ref)).toEqual([
      {
        kind: 'pack_asset',
        packId: 'happier-crew',
        assetId: 'ship',
        version: '1.0.0',
        label: 'ship',
      },
    ]);
    expect(results.unicode[0]?.emoji).toBe('🚢');
    expect(results.stickers.map((item) => item.ref.assetId)).toEqual([
      'ship-it',
    ]);
    expect(searchExpressions('  ', [pack], 10)).toEqual({
      customEmoji: [],
      unicode: [],
      stickers: [],
    });
  });

  it('browses recents, custom packs and every Unicode category, and searches into one grid', () => {
    const browse = buildEmojiRows(
      '',
      [pack],
      [{ kind: 'unicode', emoji: '🎉' }],
    );
    expect(browse.rows[0]).toMatchObject({ kind: 'title', key: 'recent' });
    expect(browse.rows.some((row) => row.key === 'pack:happier-crew')).toBe(
      true,
    );
    expect(browse.categoryRowIndex.size).toBe(8);
    const search = buildEmojiRows('ship', [pack], []);
    expect(search.rows.every((row) => row.kind === 'emoji')).toBe(true);
  });
  it('renders vector icons in the emoji category jump strip instead of raw emoji text', async () => {
    const screen = await renderScreen(
      <ExpressionPickerView
        recentsScope={null}
        mode="compose"
        onPick={noop}
        onClose={noop}
        gifSource={null}
        askBeforeLoadingExternalGifs={false}
        onAlwaysLoadGifs={noop}
        onManagePacks={noop}
      />,
    );
    const bar = screen.findByTestId('expression-picker-categories');
    expect(bar).not.toBeNull();
    const textNodes = bar!.findAll((node) => Object.is(node.type, 'Text'));
    expect(textNodes).toHaveLength(0);
  });
});

describe('installed pack members', () => {
  it.each([
    { mediaDelivery: undefined, expected: 'send' },
    { mediaDelivery: 'draft', expected: 'draft' },
  ] as const)('uses $expected delivery for an installed sticker at its exact published version', async ({ mediaDelivery, expected }) => {
    const { ExpressionComposerControl } = await import('./ExpressionComposerControl');
    const onExpressionAttachment = vi.fn();
    const publishedPackId = 'community/crew-stickers';
    const screen = await renderScreen(
      <ExpressionComposerControl
        size={28}
        onInsertText={noop}
        onExpressionAttachment={onExpressionAttachment}
        installedPacks={[{ ...stickers, publishedPackId }]}
        {...(mediaDelivery ? { mediaDelivery } : {})}
      />,
      {
        createNodeMock: (element) => element.type === 'View' && element.props.collapsable === false ? ({
          measureInWindow: (measure: (x: number, y: number, width: number, height: number) => void) =>
            measure(50, 450, 28, 28),
        }) : null,
      },
    );
    await screen.pressByTestIdAsync('agent-input-expression');
    await screen.pressByTestIdAsync('expression-picker-tab:stickers');
    await screen.pressByTestIdAsync('expression-sticker-ship-it');
    expect(onExpressionAttachment).toHaveBeenCalledWith(
      expect.objectContaining({
        value: { kind: 'pack_asset', packId: publishedPackId, assetId: 'ship-it', version: '2.0.0', label: 'Ship it' },
      }),
      expected,
    );
  });

  // Store payload labels may carry padding, and a member can be unusable as a portable reference.
  const padded = {
    packId: 'padded',
    title: 'Padded',
    pack: {
      kind: 'asset',
      version: '3',
      itemType: 'emoji',
      items: [
        { id: 'ship', label: '  ship  ', mediaType: 'image/png', contentBase64: 'iVBORw0KGgo=' },
        { id: 'blank', label: '   ', mediaType: 'image/png', contentBase64: 'iVBORw0KGgo=' },
      ],
    },
  } satisfies ExpressionInstalledPack;
  const ship = { kind: 'pack_asset', packId: 'padded', assetId: 'ship', version: '3', label: 'ship' } as const;

  it('shows, searches and remembers only exact references from the Store installed-member projection', () => {
    expect(searchExpressions('ship', [padded], 10).customEmoji.map((item) => item.ref)).toEqual([ship]);
    const browse = buildEmojiRows('', [padded], [
      { ...ship, label: 'old name' },
      { ...ship, version: '2' },
      { kind: 'unicode', emoji: '🎉' },
    ]);
    const cells = browse.rows.flatMap((row) => (row.kind === 'emoji' ? row.cells : []));
    const packRefs = cells.flatMap((cell) => (cell.kind === 'pack' ? [cell.item.ref] : []));
    // One recent (current label, current version) plus the pack section's one valid member.
    expect(packRefs).toEqual([ship, ship]);
    const recentRow = browse.rows.find((row) => row.key === 'recent:0');
    expect(recentRow?.kind === 'emoji' ? recentRow.cells.map((cell) => cell.kind) : []).toEqual(['pack', 'unicode']);
  });
});

describe('expressions dev specimen', () => {
    it('mounts every Design Lab state with the real picker', async () => {
        const { ExpressionsSpecimen } = await import('@/components/dev/expressions/ExpressionsSpecimen');
        for (const state of ['emoji', 'stickers', 'consent', 'noGifs', 'react', 'noPacks', 'postedGif'] as const) {
            const screen = await renderScreen(<ExpressionsSpecimen state={state} />);
            expect(screen.findByTestId(state === 'postedGif' ? 'dev-expressions-posted-gif' : `dev-expressions-${state}`)).not.toBeNull();
        }
    });
});
