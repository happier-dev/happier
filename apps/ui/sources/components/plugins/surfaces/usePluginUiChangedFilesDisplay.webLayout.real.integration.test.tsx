// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';
import type { ScmFileViewedSource } from '@happier-dev/plugin-sdk/scm';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
const device = vi.hoisted(() => ({ appearance: 'light' as 'light' | 'dark' }));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    const { darkTheme } = await import('@/theme');
    const light = await createUnistylesMock();
    const dark = await createUnistylesMock({ theme: darkTheme, rt: { themeName: 'dark', colorScheme: 'dark' } });
    return { ...light, useUnistyles: () => (device.appearance === 'light' ? light : dark).useUnistyles() };
});
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// The account settings are the storage boundary: this person reads change lists as folders.
const settings = vi.hoisted(() => ({ scmChangedFilesLayout: 'tree' as unknown }));
vi.mock('@/sync/domains/state/storage', async (importOriginal) => ({
    ...await importOriginal<object>(),
    useSettingMutable: (key: string) => [key === 'scmChangedFilesLayout' ? settings.scmChangedFilesLayout : undefined, () => {}],
}));

const FILES = [
    ['apps/ui/sources/components/settings/reviews/ReviewsSettingsView.tsx', 148, 12],
    ['apps/ui/sources/components/settings/reviews/WalkthroughSavedSettings.tsx', 36, 4],
    ['apps/ui/sources/components/settings/sourceControl/SourceControlSettingsView.tsx', 3, 211],
    ['apps/docs/content/docs/code/reviews.mdx', 9, 2],
    ['package.json', 1, 1],
] as const;
const VIEWED: ScmFileViewedSource = {
    getFile: path => VIEWED_FILES.get(path)!,
    subscribeFile: () => () => {},
    getSnapshot: () => VIEWED_READY,
    subscribeStatus: () => () => {},
    subscribeChanges: () => () => {},
    getViewedPaths: () => new Set(),
    setViewed: async () => true,
    refresh: async () => {},
};
const VIEWED_READY = { status: 'ready' as const, headOid: 'head', errorCode: null };
const VIEWED_FILES = new Map(FILES.map(([path], index) => [path as string, { state: index === 0 ? 'viewed' as const : 'unviewed' as const, pending: false, errorCode: null }]));

installWebLayoutBridge();
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it.each([[390, 'light'], [390, 'dark'], [900, 'light'], [900, 'dark']] as const)('sets a pull request\'s files under their folders at %i px (%s)', async (width, appearance) => {
    device.appearance = appearance;
    const { PluginUiProvider } = await import('@happier-dev/plugin-ui/advanced');
    const { TriageChangedFilesList, TriageChangedFilesProgress } = await import('@happier-dev/triage-sources/ui');
    const { createHostApiStub, createSurfaceContext } = await import('../../../../../../packages/plugin-ui/src/surfaceFixture.testSupport');
    const { PluginUiPresentationHostProviderInternal } = await import('../../../../../../packages/plugin-ui/src/presentationHost/context');
    const { createPluginUiPrivatePresentationHost } = await import('./pluginUiPrivatePresentationHost');
    const { projectPluginUiHostPalette, projectPluginUiTheme } = await import('./pluginUiThemeProjection');
    const themes = await import('@/theme');
    const theme = appearance === 'light' ? themes.lightTheme : themes.darkTheme;
    const context = { ...createSurfaceContext(), theme: projectPluginUiTheme(theme) };
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
        await act(async () => root.render(
            <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
                <PluginUiPresentationHostProviderInternal host={createPluginUiPrivatePresentationHost(undefined, { palette: projectPluginUiHostPalette(theme) })}>
                    <View style={{ width, height: 600, backgroundColor: theme.colors.surface.base }}>
                        <TriageChangedFilesList accessibilityLabel="Changed files" accessibilityLabelKey="fixture.files"
                            sections={[{ key: 'source', title: 'Source', data: FILES.map(([path, additions, deletions]) => ({
                                path, lines: { additions, deletions }, diffAvailable: true })) }]}
                            focusPath={null} onFocusPath={() => {}} active
                            viewed={{ source: VIEWED, labels: { viewed: 'Viewed', notSaved: 'Not saved to GitHub' } }}
                            renderBody={() => null} header={<TriageChangedFilesProgress value="1 of 5 viewed" />} />
                    </View>
                </PluginUiPresentationHostProviderInternal>
            </PluginUiProvider>));
        const layout = await measureWebLayout(container, { viewport: { width, height: 600 }, settle: replay => act(replay) });
        const folder = layout.rect('triage-file-folder:apps/ui/sources/components/settings');
        const box = layout.rect('triage-file-viewed:apps/ui/sources/components/settings/reviews/ReviewsSettingsView.tsx');
        const layoutSwitch = layout.rect('plugin-changed-files-layout:tree');
        // Every row keeps its mark and stays one line inside the screen, however deep it stands.
        expect(box.right).toBeLessThanOrEqual(width);
        expect(box.top).toBeGreaterThanOrEqual(folder.bottom - 1);
        expect(folder.height).toBeLessThanOrEqual(48);
        expect(layoutSwitch.right).toBeLessThanOrEqual(width);
        expect(layoutSwitch.bottom).toBeLessThanOrEqual(folder.top + 1);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});
