import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, renderSettingsView, standardCleanup } from '@/dev/testkit';
import { createThemeProfileDraft } from '@/theme/profiles/createThemeProfileDraft';
import { parseThemeProfileDocument } from '@happier-dev/protocol/account/settings/themeProfiles';
import { projectThemeLibraryEntry } from '@/theme/profiles/themeProfilePresentation';
import { measureMountedCollections } from '@/dev/testkit/render/renderInCollectionLayout';
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
afterEach(standardCleanup);
const { ThemeLibraryView } = await import('./ThemeLibraryView');
const { StoreThemeListing } = await import('@/components/store/StoreThemeListing');
const { ThemeMiniaturePreview } = await import('@/components/settings/appearance/ThemeModePreview');
function document(id: string, name: string) {
    const parsed = parseThemeProfileDocument(createThemeProfileDraft({ id, name, now: '2026-11-16T12:00:00.000Z' }));
    if (!parsed.ok) throw new Error('Invalid fixture');
    return parsed.document;
}
const firstId = '11111111-1111-4111-8111-111111111111';
it('windows the faces of a 200-theme Store package through the visual picker page window', async () => {
    const miniature = projectThemeLibraryEntry(document(firstId, 'Preview')).miniature;
    const onTryFace = vi.fn();
    const screen = await renderSettingsView(<StoreThemeListing name="Theme collection" kicker="Theme" meta="Publisher"
        description={null} faces={Array.from({ length: 200 }, (_, index) => ({ id: `face-${index}`,
            name: `Face ${index}`, mode: 'light', miniature }))}
        facesState="ready" tryingFaceId={null} preferredFaceId="face-0" here="This device" installed={false}
        facts={[]} busy={null} onTryFace={onTryFace} onRevert={() => {}} onInstall={() => {}} onRetryFaces={() => {}}
        testID="store-theme-census" />);
    await act(async () => {
        for (const node of screen.tree.root.findAll(node => typeof node.type === 'string'
            && ['store-theme-census', 'store-theme-census:face'].includes(node.props.testID)
            && typeof node.props.onLayout === 'function')) {
            node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 600 } } });
        }
    });
    await measureMountedCollections(screen, { width: 390, height: 600 });
    const previews = screen.findAllByType(ThemeMiniaturePreview);
    expect(previews.length).toBeGreaterThan(0);
    expect(previews.length).toBeLessThan(200);
    await screen.pressByTestIdAsync('store-theme-census:face:face-0');
    expect(onTryFace).toHaveBeenCalledExactlyOnceWith('face-0');
});

it('windows a 200-theme library through the visual picker page window', async () => {
    const miniature = projectThemeLibraryEntry(document(firstId, 'Preview')).miniature;
    const preview = { kind: 'miniature' as const, miniature };
    const screen = await renderSettingsView(<ThemeLibraryView mode="light" selectedKey="theme-0"
        slots={{ light: { mode: 'light', name: 'Light', sourceLabel: 'Built-in', preview, showing: true },
            dark: { mode: 'dark', name: 'Dark', sourceLabel: 'Built-in', preview, showing: false } }}
        tiles={Array.from({ length: 200 }, (_, index) => ({ key: `theme-${index}`, name: `Theme ${index}`,
            sourceLabel: 'Made by you', preview, menu: [] }))}
        showOwnThemesEmpty={false} addMenu={[]} onChooseMode={() => {}} onChooseTheme={() => {}} />);
    await act(async () => {
        for (const node of screen.tree.root.findAll(node => typeof node.type === 'string'
            && (node.props.testID === 'settings-theme-profiles-screen' || node.props.testID === 'settings-theme-light-library' || node.props.testID === 'settings-theme-light-library:stage')
            && typeof node.props.onLayout === 'function')) {
            node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 960, height: 600 } } });
        }
    });
    await measureMountedCollections(screen, { width: 960, height: 600 });
    const tiles = screen.tree.root.findAll(node => typeof node.props.testID === 'string'
        && /^settings-theme-light:theme-\d+$/.test(node.props.testID) && typeof node.type === 'string');
    expect(tiles.length).toBeGreaterThan(0);
    expect(tiles.length).toBeLessThan(200);
});

it('shows Retry instead of the empty invitation when the theme inventory fails', async () => {
    const { useThemeLibraryModel } = await import('./useThemeLibraryModel');
    const { buildThemePresetSourceOptions } = await import('./themeProfilePresetOptions');
    const options = buildThemePresetSourceOptions([]);
    const retry = vi.fn();
    const execute: import('./useThemeActionExecution').ThemeUiActionExecute = async () => {
        throw new Error('No action expected while reading theme headers');
    };
    function Library({ failed }: Readonly<{ failed: boolean }>) {
        const props = useThemeLibraryModel({
            options, selection: { light: null, dark: null }, showing: 'light', inventoryLoaded: true, failed, retry,
            labels: { sourceYours: 'Yours', sourceStore: 'Store', sourcePlugin: 'Plugin', editTheme: 'Edit', exportFile: 'Export' },
            onCreate() {}, onEdit() {}, onExport() {}, onImport() {},
        }, execute);
        return <ThemeLibraryView {...props} />;
    }
    const screen = await renderSettingsView(<Library failed />);
    const notice = screen.findByTestId('settings-theme-notice');
    expect(notice).not.toBeNull();
    expect(screen.findByTestId('settings-theme-profile-custom-empty')).toBeNull();
    const repair = notice!.findAll(node => typeof node.props.onPress === 'function')[0];
    await act(async () => { repair!.props.onPress(); });
    expect(retry).toHaveBeenCalledOnce();

    await screen.update(<Library failed={false} />);
    expect(screen.findByTestId('settings-theme-profile-custom-empty')).not.toBeNull();
    expect(screen.findByTestId('settings-theme-notice')).toBeNull();
});

it('shows omitted theme parts and phone CSS coverage beside the update repair', async () => {
    const miniature = projectThemeLibraryEntry(document(firstId, 'Preview')).miniature;
    const preview = { kind: 'miniature' as const, miniature };
    const update = vi.fn();
    const screen = await renderSettingsView(<ThemeLibraryView mode="light" selectedKey="light"
        slots={{ light: { mode: 'light', name: 'Light', sourceLabel: 'Built-in', preview, showing: true },
            dark: { mode: 'dark', name: 'Dark', sourceLabel: 'Built-in', preview, showing: false } }}
        tiles={[]} showOwnThemesEmpty={false} addMenu={[]} onChooseMode={() => {}} onChooseTheme={() => {}}
        facts={[{ kind: 'partial', name: 'Future', unsupportedPaths: ['style.futurePresentation'], webOnlyRules: 2, onUpdate: update }]} />);
    const notice = screen.findByTestId('settings-theme-notice');
    expect(notice).not.toBeNull();
    const text = notice!.findAll(node => typeof node.type === 'string').flatMap(node => node.children).join(' ');
    expect(text).toContain('style.futurePresentation');
    expect(text).toContain('count=2');
    const repair = notice!.findAll(node => typeof node.props.onPress === 'function')[0];
    expect(repair).toBeDefined();
    await act(async () => { repair!.props.onPress(); });
    expect(update).toHaveBeenCalledOnce();
});
