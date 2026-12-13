import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { composeUsageRecap, UsageAnalyticsQueryResponseSchema, UsageRecapPrivateComposeInputSchema } from '@happier-dev/protocol';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { resolveUsagePageAggregation } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { ModalProvider } from '@/modal';
import { renderUsageRecapImage } from './renderUsageRecapImage';
import { USAGE_STAT_CARD_SIZES } from './usageStatCardStyles';

const platform = vi.hoisted(() => ({ OS: 'web' }));
vi.mock('react-native', async () => ({
  ...(await (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock()),
  Platform: { get OS() { return platform.OS; }, select: (choices: Record<string, unknown>) => choices[platform.OS] ?? choices.default },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
const modal = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }));
vi.mock('@/modal', () => modal.module);
vi.mock('@/components/atmosphere/PlanetCanvas', async () => {
  const { PlanetCanvas: NativePlanetCanvas } = await import('@/components/atmosphere/PlanetCanvas.native');
  const { PlanetCanvas: WebPlanetCanvas } = await import('@/components/atmosphere/PlanetCanvas.web');
  return {
    PlanetCanvas: (props: React.ComponentProps<typeof NativePlanetCanvas>) => platform.OS === 'web'
      ? <WebPlanetCanvas {...props} />
      : <NativePlanetCanvas {...props} />,
  };
});
const capture = vi.hoisted(() => ({ run: vi.fn<() => Promise<void>>(), drawDot: vi.fn(), painted: '' }));
const files = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/expoFileSystem')).createExpoFileSystemFileMock());
vi.mock('expo-file-system', () => files.module);
vi.mock('react-native-view-shot', () => ({
  captureRef: async (node: { accessibilityLabel: string }) => {
    if (platform.OS === 'web') capture.painted = node.accessibilityLabel;
    await capture.run();
    return platform.OS === 'web' ? 'data:image/png;base64,iVBORw==' : 'file:///tmp/recap.png';
  },
  releaseCapture: () => files.files.delete('file:///tmp/recap.png'),
}));
vi.mock('@shopify/react-native-skia', async () => {
  const { createReactNativeSkiaMock } = await import('@/dev/testkit/mocks/reactNativeSkia');
  const skia = createReactNativeSkiaMock();
  return {
    ...skia,
    ImageFormat: { PNG: 0 },
    Skia: { ...skia.Skia, Color: (color: string) => color, Surface: { Make: () => ({
      getCanvas: () => ({ clear: () => undefined, scale: () => undefined, drawPicture: () => undefined }),
      flush: () => undefined,
      makeImageSnapshot: () => ({ encodeToBase64: () => 'iVBORw==', dispose: () => undefined }),
      dispose: () => undefined,
    }) } },
  };
});
afterEach(() => {
  standardCleanup(); capture.run.mockReset(); capture.drawDot.mockClear(); files.files.clear(); modal.module.Modal.hideAll(); platform.OS = 'web';
});

const captureScreenOptions: NonNullable<Parameters<typeof renderScreen>[1]> = {
  createNodeMock: element => {
    if (element.type !== 'canvas') return element.props;
    const context = {
      setTransform() {}, clearRect() {}, beginPath() {}, arc: capture.drawDot, fill() {},
    };
    return { ...element.props, getContext: () => context };
  },
};

const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 900 } });
const accounting = UsageAnalyticsQueryResponseSchema.parse({ v: 1,
  totals: { eventCount: 1, tokens: { input: 10, output: 2, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 12 },
    cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } },
});
const composed = composeUsageRecap({
  input: UsageRecapPrivateComposeInputSchema.parse({ query, style: 'sigil', format: 'story', selectedFields: ['tokens'] }),
  snapshot: resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value: accounting, status: 'available', asOfMs: 900 }] }, bundledUsageModelPriceCatalog).results[0]!,
});
if (composed.kind !== 'composed') throw new Error('The canonical recap producer must admit the image fixture');

describe('client recap image rendering through the shared private card', () => {
  it('captures native Recap only after the planet has rendered to a capturable view', async () => {
    platform.OS = 'ios';
    files.files.set('file:///tmp/recap.png', [137, 80, 78, 71]);
    const screen = await renderScreen(<ModalProvider children={null} />, captureScreenOptions);
    let pending!: ReturnType<typeof renderUsageRecapImage>;
    await act(async () => { pending = renderUsageRecapImage(composed, {}); });
    await act(async () => {
      screen.findByTestId('usage-recap-image.stage')!.props.onLayout();
      await vi.dynamicImportSettled();
    });
    expect(capture.run).not.toHaveBeenCalled();
    await act(async () => {
      screen.findByTestId('usage-recap-image.planet')!.props.onDisplay();
      await expect(pending).resolves.toEqual({ kind: 'rendered', base64: 'iVBORw==' });
    });
    expect(capture.run).toHaveBeenCalledTimes(1);
  });

  it('produces pixels from the real selected preview without sharing or uploading them', async () => {
    const screen = await renderScreen(<ModalProvider children={null} />, captureScreenOptions);
    let pending!: ReturnType<typeof renderUsageRecapImage>;
    await act(async () => { pending = renderUsageRecapImage(composed, {}); });
    const card = screen.findByTestId('usage-recap-image.card')!;
    const label = card.props.accessibilityLabel;
    expect(label).toContain('12');
    expect(label).not.toMatch(/\$|private/);
    await act(async () => {
      screen.findByTestId('usage-recap-image.stage')!.props.onLayout();
      expect(await pending).toEqual({ kind: 'rendered', base64: 'iVBORw==' });
    });
    expect(capture.drawDot).toHaveBeenCalled();
    expect(capture.painted).toBe(label);
    expect(screen.findByTestId('usage-recap-image.card')).toBeNull();
  });

  it('exports Daybreak with its headline figure drawn in the planet\'s dots at the square size (s2card-C, Nsq)', async () => {
    const daybreak = composeUsageRecap({
      input: UsageRecapPrivateComposeInputSchema.parse({ query, style: 'daybreak', format: 'square', selectedFields: ['tokens'] }),
      snapshot: resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value: accounting, status: 'available', asOfMs: 900 }] }, bundledUsageModelPriceCatalog).results[0]!,
    });
    if (daybreak.kind !== 'composed') throw new Error('The canonical recap producer must admit the Daybreak fixture');
    const screen = await renderScreen(<ModalProvider children={null} />, captureScreenOptions);
    let pending!: ReturnType<typeof renderUsageRecapImage>;
    await act(async () => { pending = renderUsageRecapImage(daybreak, {}); });
    const card = screen.findByTestId('usage-recap-image.card')!;
    expect(JSON.stringify(screen.findHostByTestId('usage-recap-image.card')!.props.style))
      .toContain(JSON.stringify(USAGE_STAT_CARD_SIZES.square).slice(1, -1));
    // The figure is drawn, not set in type; the card's name still says it.
    // DotLattice is memoized, so it is found by its drawing props rather than its wrapper type.
    expect(card.findAll(node => Array.isArray(node.props.cells) && typeof node.props.pitch === 'number')).not.toHaveLength(0);
    expect(card.findAll(node => node.props.children === '12')).toHaveLength(0);
    expect(card.props.accessibilityLabel).toContain('12');
    await act(async () => {
      screen.findByTestId('usage-recap-image.stage')!.props.onLayout();
      expect(await pending).toEqual({ kind: 'rendered', base64: 'iVBORw==' });
    });
  });

  it('settles unavailable and removes the preview when cancelled during native/browser rendering', async () => {
    const screen = await renderScreen(<ModalProvider children={null} />, captureScreenOptions);
    const controller = new AbortController();
    let release!: () => void;
    let started!: () => void;
    const captureStarted = new Promise<void>(resolve => { started = resolve; });
    capture.run.mockImplementation(() => new Promise(resolve => { release = resolve; started(); }));
    let pending!: ReturnType<typeof renderUsageRecapImage>;
    await act(async () => { pending = renderUsageRecapImage(composed, { signal: controller.signal }); });
    await act(async () => { screen.findByTestId('usage-recap-image.stage')!.props.onLayout(); await captureStarted; });
    await act(async () => { controller.abort(); });
    await expect(pending).resolves.toMatchObject({ kind: 'unavailable' });
    expect(screen.findByTestId('usage-recap-image.card')).toBeNull();
    await act(async () => { release(); });
    await expect(pending).resolves.toMatchObject({ kind: 'unavailable' });
  });

  it('returns explicit unavailability when no client presentation host is mounted', async () => {
    modal.spies.show.mockReturnValueOnce('');
    await expect(renderUsageRecapImage(composed, {})).resolves.toEqual({ kind: 'unavailable', reason: 'render_target_unavailable' });
  });
  it('settles unavailable if the mounted image stage is removed by the modal owner', async () => {
    await renderScreen(<ModalProvider children={null} />, captureScreenOptions);
    let settled: unknown;
    await act(async () => { void renderUsageRecapImage(composed, {}).then(result => { settled = result; }); });
    await act(async () => { modal.module.Modal.hideAll(); });
    expect(settled).toEqual({ kind: 'unavailable', reason: 'render_target_unavailable' });
  });
});
