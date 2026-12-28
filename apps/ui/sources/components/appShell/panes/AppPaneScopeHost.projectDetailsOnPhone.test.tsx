import * as React from 'react';
import Color from 'color';
import { Dimensions, Platform, Pressable, StyleSheet, View } from 'react-native';
import { describe, expect, it, vi } from 'vitest';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

const platform = vi.hoisted(() => ({ os: 'android' }));

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    const window = { width: 393, height: 873, scale: 2.75, fontScale: 1 };
    return createReactNativeNativeMock({ platformOS: 'android' }, {
        Platform: { get OS() { return platform.os; }, select: <T,>(choices: Partial<Record<string, T>>) => choices[platform.os] ?? choices.native ?? choices.default },
        Dimensions: { get: () => window, addEventListener: () => ({ remove() {} }) },
        useWindowDimensions: () => window,
    });
});
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
installDisconnectedServerSocketBoundary();
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();
const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
const { renderScreen } = await import('@/dev/testkit/render/renderScreen');
const { AppPaneProvider } = await import('./AppPaneProvider');
const { useAppPaneScope } = await import('./hooks/useAppPaneScope');
const { AppPaneScopeHost } = await import('./AppPaneScopeHost');
const { createWorkspaceFileDetailsTab } = await import('./details/fileDetailsTab');
const { useLayoutPresentationActive } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');

const { ProjectPageBackProvider, useProjectPageBack, useProjectPageBackRegistration } = await import('@/components/projects/detail/projectPageBack');
const { useProjectRouteHeaderOptions } = await import('@/components/projects/detail/useProjectRouteHeaderOptions');
const { createProjectCommitDetailsTab } = await import('@/components/projects/detail/projectDetailsTabBuilders');
const { GlassMaterialSettingsProvider } = await import('@/components/ui/glass/useGlassMaterialSettings');
const { GlassRuntimeEnvironmentProvider } = await import('@/components/ui/glass/glassRuntimeEnvironment');
const { glassPresetMaterials } = await import('@/components/ui/glass/glassMaterial');

function ProjectWithHeader({ onPageBack }: { onPageBack?: () => void }) {
    const { onBack, register } = useProjectPageBackRegistration();
    const options = useProjectRouteHeaderOptions({
        workspaceRef: null, testIdPrefix: 'project-header', showWorktreesButton: false, onOpenTerminal() {},
        onBack: onBack ?? undefined,
    });
    const HeaderLeft = options.headerLeft as React.ComponentType;
    return <ProjectPageBackProvider value={register}>
        <HeaderLeft />
        <ProjectCode onPageBack={onPageBack} />
    </ProjectPageBackProvider>;
}

const scopeId = 'project-scope';

function FileDetails() {
    const presented = useLayoutPresentationActive();
    return presented ? <View testID="visible-file-details" /> : null;
}

function ProjectCode({ onPageBack }: { onPageBack?: () => void }) {
    useProjectPageBack(onPageBack !== undefined, () => onPageBack?.());
    const { openDetailsTab } = useAppPaneScope(scopeId);
    return <AppPaneScopeHost
        scopeId={scopeId}
        surfaceScope={{ targetKind: 'project', projectId: 'repo', projectionPhase: 'current' }}
        main={<View>
            <Pressable testID="project-code-file"
                onPress={() => openDetailsTab(createWorkspaceFileDetailsTab('theme-code.ts'), { intent: 'preview', origin: 'main' })} />
            <Pressable testID="project-code-commit"
                onPress={() => {
                    const tab = createProjectCommitDetailsTab('fb5c78b4b81');
                    if (tab) openDetailsTab(tab, { intent: 'preview', origin: 'main' });
                }} />
        </View>}
        detailsPaneBuiltinAdapter={{
            destinationIds: ['details'],
            defaultDestinationId: 'details',
            render: () => <FileDetails />,
        }}
    />;
}

describe('Project details on native phones', () => {
    it.each(['ios', 'android'])('closes an in-place commit via the visible Project header on %s', async (os) => {
        platform.os = os;
        try {
            await upsertAndActivateServer({ serverUrl: 'https://project-phone', name: 'project-phone' });
            const onPageBack = vi.fn();
            const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
                <AppPaneProvider><ProjectWithHeader onPageBack={onPageBack} /></AppPaneProvider>
            </InjectedAuthProvider>);
            try {
                const list = screen.findByTestId('project-code-commit');
                await screen.pressByTestIdAsync('project-code-commit');
                expect(screen.findByTestId('visible-file-details')).toBeTruthy();
                await screen.pressByTestIdAsync('project-header-back');
                expect(screen.findByTestId('visible-file-details')).toBeFalsy();
                expect(screen.findByTestId('project-code-commit')).toBe(list);
                expect(onPageBack).not.toHaveBeenCalled();
                await screen.pressByTestIdAsync('project-header-back');
                expect(onPageBack).toHaveBeenCalledOnce();
            } finally { await screen.unmount(); }
        } finally { platform.os = 'android'; }
    });

    it('puts a file on opaque page paint even with translucent content material', async () => {
        await upsertAndActivateServer({ serverUrl: 'https://project-phone', name: 'project-phone' });
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
            <GlassRuntimeEnvironmentProvider value={{ atmosphereBehind: 'wallpaper' }}>
                <GlassMaterialSettingsProvider value={{ glassSurfaceMaterials: {
                    ...glassPresetMaterials('clear'), content: { blur: 'light', opacity: 0.23 },
                } }}>
                    <AppPaneProvider><ProjectWithHeader /></AppPaneProvider>
                </GlassMaterialSettingsProvider>
            </GlassRuntimeEnvironmentProvider>
        </InjectedAuthProvider>);
        try {
            await screen.pressByTestIdAsync('project-code-file');
            const pane = screen.findByTestId('multi-pane-details-overlay')!;
            const details = screen.findByTestId('visible-file-details')!;
            const paints: string[] = [];
            for (let node = details.parent; node && node !== pane; node = node.parent) {
                if (typeof node.type !== 'string') continue;
                const paint = StyleSheet.flatten(node.props.style)?.backgroundColor;
                if (typeof paint === 'string') paints.push(paint);
            }
            expect(paints[0]).toBeDefined();
            expect(Color(paints[0]).alpha()).toBe(1);
        } finally { await screen.unmount(); }
    });

    it('keeps the Code list outside touch and accessibility with no scrim target', async () => {
        await upsertAndActivateServer({ serverUrl: 'https://project-phone', name: 'project-phone' });
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
            <AppPaneProvider><ProjectWithHeader /></AppPaneProvider>
        </InjectedAuthProvider>);
        try {
            await screen.pressByTestIdAsync('project-code-file');
            expect(screen.findByTestId('multi-pane-main-underlay')?.props).toMatchObject({
                pointerEvents: 'none', accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants',
            });
            expect(screen.findByTestId('multi-pane-details-scrim')).toBeFalsy();
        } finally { await screen.unmount(); }
    });
    it('presents the opened file and returns to the Code list when dismissed', async () => {
        expect(Platform.OS).toBe('android');
        expect(Dimensions.get('window').width).toBe(393);
        await upsertAndActivateServer({ serverUrl: 'https://project-phone', name: 'project-phone' });
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
            <AppPaneProvider><ProjectWithHeader /></AppPaneProvider>
        </InjectedAuthProvider>);
        try {
            expect(screen.findByTestId('visible-file-details')).toBeFalsy();
            await screen.pressByTestIdAsync('project-code-file');
            expect(screen.findByTestId('visible-file-details')).toBeTruthy();

            await screen.pressByTestIdAsync('project-header-back');
            expect(screen.findByTestId('visible-file-details')).toBeFalsy();
            expect(screen.findByTestId('project-code-file')).toBeTruthy();
        } finally { await screen.unmount(); }
    });
});
