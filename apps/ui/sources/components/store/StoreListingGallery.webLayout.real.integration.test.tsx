// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';

// Real react-native-web layout in a real Chromium. `HAPPIER_WEB_LAYOUT_SHOTS=<dir>` also saves each settled frame,
// `HAPPIER_WEB_LAYOUT_THEME=dark` and `HAPPIER_WEB_LAYOUT_LANGUAGE=de` draw them that way.
const shots = process.env.HAPPIER_WEB_LAYOUT_SHOTS;
const dark = process.env.HAPPIER_WEB_LAYOUT_THEME === 'dark';
const language = process.env.HAPPIER_WEB_LAYOUT_LANGUAGE === 'de' ? 'de' : 'en';

const svg = (width: number, height: number, ground: string, shapes: string) => `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${ground}"/>${shapes}</svg>`)}`;
/** Plain shapes in the publisher's order: landscape, wide, portrait, landscape. The fifth never arrives. */
const art: Record<string, string> = {
    a: svg(900, 600, '#e8c9a0', '<circle cx="450" cy="300" r="170" fill="#b4532a"/>'),
    b: svg(1200, 500, '#9fc5c0', '<rect x="120" y="120" width="960" height="260" rx="40" fill="#1f5a5c"/>'),
    c: svg(500, 900, '#c8bfe4', '<path d="M250 200 L430 700 L70 700 Z" fill="#51408f"/>'),
    d: svg(900, 600, '#c9d79c', '<circle cx="300" cy="300" r="120" fill="#5c7324"/><circle cx="620" cy="300" r="120" fill="#33420f"/>'),
};
const keys = (letters: string) => [...letters].map(letter => letter.repeat(64));

installSettingsViewCommonModuleMocks({
    reactNative: async () => vi.importActual('react-native-web'),
    storage: 'real',
    text: async () => vi.importActual('@/text'),
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        const { darkTheme } = await import('@/theme');
        return createUnistylesMock(dark ? { theme: darkTheme as never, rt: { themeName: 'dark', colorScheme: 'dark' } } : undefined);
    },
});
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const { View, ScrollView, Text } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
});
// The image decoder is a platform boundary: a plain browser picture, whose bytes this file draws.
vi.mock('expo-image', () => ({ Image: (props: { source: { uri: string }; contentFit?: React.CSSProperties['objectFit'] }) =>
    <img alt="" src={art[props.source.uri.at(-1)!]} style={{ position: 'absolute', width: '100%', height: '100%', objectFit: props.contentFit }} /> }));

const { View } = await import('react-native');
const { darkTheme, lightTheme } = await import('@/theme');
const { preloadTranslations, setPreferredLanguageFromSettings, t } = await import('@/text');
const { CapabilityListingDetail } = await import('@/components/capabilities/add/CapabilityAddModal');
const { CapabilityDetailHeader } = await import('@/components/capabilities/detail/CapabilityDetailHeader');
const { StoreListingFacts } = await import('./StoreListingFacts');
const { StoreListingGallery } = await import('./StoreListingGallery');
const { StoreThemeListing } = await import('./StoreThemeListing');

const viewportProperties = [
    { target: document.documentElement, key: 'clientWidth' }, { target: document.documentElement, key: 'clientHeight' },
    { target: window.screen, key: 'width' }, { target: window.screen, key: 'height' },
];
const previousDescriptors = viewportProperties.map(({ target, key }) => Object.getOwnPropertyDescriptor(target, key));
function setViewport(width: number) {
    viewportProperties.forEach(({ target, key }) => Object.defineProperty(target, key, {
        configurable: true, value: key === 'width' || key === 'clientWidth' ? width : 900 }));
    window.dispatchEvent(new Event('resize'));
}
beforeEach(async () => {
    installWebLayoutBridge();
    await preloadTranslations(language);
    setPreferredLanguageFromSettings(language);
});
afterEach(() => {
    viewportProperties.forEach(({ target, key }, index) => {
        const descriptor = previousDescriptors[index];
        if (descriptor) Object.defineProperty(target, key, descriptor);
        else Reflect.deleteProperty(target, key);
    });
    window.dispatchEvent(new Event('resize'));
});

const index = { kind: 'public', catalogUrl: 'https://index.example.test/v1/community-index/catalog.json' } as const;
const gallery = (letters: string, style?: { marginVertical: number }) =>
    <StoreListingGallery index={index} slug="weekly-review" galleryKeys={keys(letters)} style={style} />;
const facts = () => <StoreListingFacts testID="facts" facts={[
    { key: 'version', label: t('common.version'), value: '3' },
    { key: 'licence', label: t('settingsPets.store.licence'), value: 'CC0-1.0' },
    { key: 'source', label: t('settingsPlugins.surfaces.listingSource'), value: 'Happier Community' }]} />;

/** A listing in its own frame, with the shipped header and facts around the pictures. */
const listing = (letters: string, phone: boolean) => <CapabilityListingDetail pushed={phone} item="weekly-review" config={{
    catalog: { itemKey: item => item }, testID: 'listing',
    renderDetail: () => <>
        <CapabilityDetailHeader testID="header" title="Weekly review" facts={{}}
            purpose="Collects the week's finished work and drafts one page for Monday." />
        {gallery(letters, { marginVertical: 24 })}
        {facts()}
    </> }} />;

const face = (id: string, name: string, mode: 'light' | 'dark', canvas: string, text: string, accent: string) => ({ id, name, mode,
    miniature: { mode, canvas, raised: canvas, text, mutedText: text, border: text, accent, radius: 'soft' as const } });
const noop = () => {};
const theme = (letters: string) => <StoreThemeListing testID="theme" name="Harbour" kicker="Theme" meta="Happier Community · 3"
    description="Quiet blues for long evenings." gallery={gallery(letters)} facesState="ready" tryingFaceId={null} preferredFaceId="dark"
    faces={[face('light', 'Harbour day', 'light', '#f4f7fa', '#1d2b38', '#2f6f9f'), face('dark', 'Harbour night', 'dark', '#14202b', '#dbe7f0', '#7cb7de')]}
    here="this Mac" installed={false} facts={[{ key: 'licence', value: 'CC0-1.0' }]} busy={null}
    onTryFace={noop} onRevert={noop} onInstall={noop} onRetryFaces={noop} />;

async function draw(node: React.ReactNode, width: number, column: number, name: string, tabPresses = 0) {
    setViewport(width);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const height = 900;
    try {
        await act(async () => root.render(<View testID="page" style={{ height, width: column, overflow: 'hidden',
            backgroundColor: (dark ? darkTheme : lightTheme).colors.surface.base }}>{node}</View>));
        return await measureWebLayout(host, { viewport: { width, height }, settle: replay => act(replay), tabPresses,
            ...(shots ? { screenshotPath: `${shots}/${name}-${width}-${dark ? 'dark' : 'light'}-${language}.png` } : {}) });
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
}

it.each([[1440, 720], [820, 820], [390, 390]])('keeps one row of equal frames on the page edge while pictures arrive (%i px)', async (width, column) => {
    const row = await draw(listing('abcde', width === 390), width, column, 'row');
    const tiles = row.rects.get('store.listing.gallery.picture')!;
    expect(tiles).toHaveLength(5);
    // The fifth picture never arrived; its frame is already the size of the others.
    for (const tile of tiles) {
        expect(tile.width).toBeCloseTo(300, 0);
        expect(tile.height).toBeCloseTo(200, 0);
        expect(tile.top).toBeCloseTo(tiles[0]!.top, 0);
    }
    const facts = row.rect('facts');
    expect(tiles[0]!.left).toBeCloseTo(facts.left, 0);
    expect(tiles[0]!.top).toBeGreaterThan(row.rect('header').bottom);
    expect(facts.top - tiles[0]!.bottom).toBeCloseTo(24, 0);
    // The page itself never scrolls sideways, and the row shows part of a next picture.
    const page = row.rect('page');
    const scroller = row.rect('store.listing.gallery.row');
    expect(scroller.right).toBeLessThanOrEqual(page.right);
    expect(tiles.some(tile => tile.left < scroller.right - 24 && tile.right > scroller.right + 24)).toBe(true);
});

it.each([[1440, 720], [390, 390]])('draws a lone picture large, and nothing without pictures (%i px)', async (width, column) => {
    const single = await draw(listing('a', width === 390), width, column, 'single');
    const [picture] = single.rects.get('store.listing.gallery.picture')!;
    expect(picture!.width).toBeCloseTo(single.rect('facts').width, 0);
    expect(picture!.width / picture!.height).toBeCloseTo(1.5, 1);
    const none = await draw(listing('', width === 390), width, column, 'none');
    expect(none.rects.has('store.listing.gallery')).toBe(false);
});

it.each([[1440, 720], [390, 390]])('puts the pictures between the faces and the facts of a theme (%i px)', async (width, column) => {
    const page = await draw(theme('abcd'), width, column, 'theme');
    const [tile] = page.rects.get('store.listing.gallery.picture')!;
    expect(tile!.left).toBeCloseTo(page.rect('theme:facts').left, 0);
    expect(tile!.top).toBeGreaterThan(page.rect('theme:face:dark').bottom);
    expect(tile!.bottom).toBeLessThan(page.rect('theme:facts').top);
});

it('reaches the pictures with Tab and leaves the ring whole', async () => {
    const row = await draw(<View style={{ padding: 24 }}>{gallery('abc')}</View>, 820, 820, 'keyboard', 2);
    expect(row.tabStops.filter(stop => stop === 'store.listing.gallery.picture')).toHaveLength(2);
    const scroller = row.rect('store.listing.gallery.row');
    expect(row.focusRings).toHaveLength(1);
    const [ring] = row.focusRings;
    expect(ring!.top).toBeGreaterThanOrEqual(scroller.top);
    expect(ring!.bottom).toBeLessThanOrEqual(scroller.bottom);
    expect(ring!.right).toBeLessThanOrEqual(scroller.right);
});

it('brings a half-visible picture in whole when the keyboard reaches it, and leaves the row still for a pointer', async () => {
    const revealed: Element[] = [];
    // jsdom scrolls nothing: the browser's own reveal is the boundary.
    const previous = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value(this: Element) { revealed.push(this); } });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(gallery('abc')));
        const tiles = [...host.querySelectorAll<HTMLElement>('[data-testid="store.listing.gallery.picture"]')];
        await act(async () => { document.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); tiles[1]!.focus(); });
        expect(revealed).toEqual([]);
        await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })); tiles[2]!.focus(); });
        expect(revealed).toEqual([tiles[2]]);
    } finally {
        await act(async () => root.unmount());
        host.remove();
        if (previous) Object.defineProperty(Element.prototype, 'scrollIntoView', previous);
        else Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    }
});
