import * as React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { createLayoutChangeEvent } from '@/dev/testkit/fixtures/nativeEventFixtures';
import { readHitArea } from '@/dev/testkit/harness/hitFrameReach';
import { pressTestInstanceAsync } from '@/dev/testkit/render/renderScreen';
import { PluginUiPresentationHostProviderInternal } from '../../../../../../packages/plugin-ui/src/presentationHost/context';

const platformState = vi.hoisted(() => ({
    os: 'ios' as 'android' | 'ios' | 'web',
    theme: undefined as import('@/theme').Theme | undefined,
}));

// Lays the pressable out at its drawn size (how the shared owner learns the drawn box), then reads the hit area it publishes.
async function layoutHitArea(read: () => ReactTestInstance | null | undefined, drawn: Readonly<{ width: number; height: number }>) {
    const before = read();
    if (!before || typeof before.props.onLayout !== 'function') throw new Error('The control declares no hit area to measure (no onLayout)');
    await act(async () => { before.props.onLayout(createLayoutChangeEvent({ x: 0, y: 0, ...drawn })); });
    const after = read();
    if (!after) throw new Error('The control unmounted while its hit area was measured');
    return readHitArea(after, drawn);
}

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const reactNative = await createReactNativeWebMock();

    return {
        ...reactNative,
        Platform: {
            ...reactNative.Platform,
            get OS() {
                return platformState.os;
            },
            select: <T,>(options: Readonly<{ android?: T; ios?: T; native?: T; web?: T; default?: T }>) => (
                options[platformState.os] ?? options.native ?? options.default
            ),
        },
    };
});

vi.mock('@/utils/platform/desktopHost', async (importOriginal) => {
    const { createDesktopHostModuleMock } = await import('@/dev/testkit/mocks/desktopHost');
    return createDesktopHostModuleMock({ importOriginal, overrides: {
    isDesktopHost: () => false,
    } });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    const unistyles = await createUnistylesMock();
    return {
        ...unistyles,
        useUnistyles: () => {
            const current = unistyles.useUnistyles();
            return { ...current, theme: platformState.theme ?? current.theme };
        },
    };
});

import { IconButton } from '../buttons/IconButton';
import { AppPresentationPlatformProvider } from './AppPresentationPlatformProvider';

function flattenStyle(style: unknown): Record<string, unknown> {
    if (Array.isArray(style)) {
        return Object.assign({}, ...style.map(flattenStyle));
    }
    return style && typeof style === 'object' ? style as Record<string, unknown> : {};
}

function resolvePressableStyle(style: unknown): Record<string, unknown> {
    return flattenStyle(typeof style === 'function'
        ? style({
            pressed: false,
            hovered: false,
            focused: false,
            selected: false,
            busy: false,
            disabled: false,
        })
        : style);
}

afterEach(() => {
    platformState.os = 'ios';
    platformState.theme = undefined;
});

describe('AppPresentationPlatformProvider', () => {
    it('opens a shared agent menu and selects an agent in the core app environment', async () => {
        const { Menu } = await import('@happier-dev/plugin-ui');
        const items = [{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }];

        function AgentMenu() {
            const [open, setOpen] = React.useState(false);
            const [selected, setSelected] = React.useState(items[0]);
            return <Menu testID="core-agent-menu" trigger={selected.label} triggerAccessibilityLabel={selected.label} open={open}
                onOpenChange={setOpen} items={items} onSelect={id => {
                    setSelected(items.find(item => item.id === id) ?? items[0]);
                    setOpen(false);
                }} />;
        }

        // The native renderer has no overlay geometry. Mount the real menu rows inline at that boundary.
        const screen = await renderScreen(<AppPresentationPlatformProvider>
            <PluginUiPresentationHostProviderInternal host={{
                renderCodeBlock: () => null,
                renderIcon: () => null,
                renderMarkdown: () => null,
                renderPopover: input => input.content({ maxHeight: 240, requestClose: input.onRequestClose }),
            }}>
                <AgentMenu />
            </PluginUiPresentationHostProviderInternal>
        </AppPresentationPlatformProvider>);
        await screen.pressByTestIdAsync('core-agent-menu');
        const codex = screen.findAllByProps({ accessibilityLabel: 'Codex', accessibilityRole: 'menuitem' })
            .find(node => typeof node.props.onPress === 'function');
        await pressTestInstanceAsync(codex, 'Codex menu row');
        expect(screen.findHostByTestId('core-agent-menu')?.props.accessibilityLabel).toBe('Codex');
    });

    it('tells shared charts and rows the person’s text size, and follows a change', async () => {
        const { useHappierTextPresentation } = await import('@happier-dev/plugin-ui/presentation');
        const { storage } = await import('@/sync/domains/state/storage');
        const previous = storage.getState().localSettings.uiFontScale;
        let scale = 0;
        function Probe() {
            scale = useHappierTextPresentation({}).metricScale;
            return null;
        }
        try {
            await renderScreen(<AppPresentationPlatformProvider><Probe /></AppPresentationPlatformProvider>);
            expect(scale).toBeCloseTo(previous);
            await act(async () => { storage.getState().applyLocalSettings({ uiFontScale: 1.7 }); });
            expect(scale).toBeCloseTo(1.7);
        } finally {
            await act(async () => { storage.getState().applyLocalSettings({ uiFontScale: previous }); });
        }
    });

    it('gives shared choice rows host fonts and selection ink, retaining consumers across equal root updates', async () => {
        const { HappierRadioChoiceList, resolveHappierPageTextStyle } = await import('@happier-dev/plugin-ui/presentation');
        const { useHappierUiTheme, useOptionalHappierUiTypography, useOptionalHappierUiPalette } = await import('@happier-dev/plugin-ui/environment');
        const { lightTheme, darkTheme } = await import('@/theme');
        const { projectPluginUiHostPalette, readPluginUiHostTypography } = await import('@/components/plugins/surfaces/pluginUiThemeProjection');
        platformState.theme = lightTheme;
        let renders = 0;
        function Choices() {
            const theme = useHappierUiTheme();
            useOptionalHappierUiTypography();
            useOptionalHappierUiPalette(theme);
            renders += 1;
            return <HappierRadioChoiceList theme={theme} presentation="rows" accessibilityLabel="Connection"
                options={[{ id: 'connect', title: 'Connect a machine' }]} value="connect" onChange={() => undefined} testIDPrefix="host-choice" />;
        }
        const children = <Choices />;
        const render = () => <AppPresentationPlatformProvider>{children}</AppPresentationPlatformProvider>;
        const screen = await renderScreen(render());
        const assertHostStyle = (theme: typeof lightTheme) => {
            const title = screen.findAll((node) => typeof node.type === 'string' && node.props.children === 'Connect a machine')[0]!;
            expect(flattenStyle(title.props.style).fontFamily).toBe(resolveHappierPageTextStyle('rowTitle', readPluginUiHostTypography(theme)).fontFamily);
            expect(flattenStyle(screen.findHostByTestId('host-choice:connect:row')?.props.style).backgroundColor)
                .toBe(projectPluginUiHostPalette(theme).choiceSelected);
        };
        assertHostStyle(lightTheme);
        const initialRenders = renders;
        for (let update = 0; update < 3; update += 1) {
            platformState.theme = { ...lightTheme };
            await screen.update(render());
        }
        expect(renders).toBe(initialRenders);
        platformState.theme = darkTheme;
        await screen.update(render());
        assertHostStyle(darkTheme);
        expect(renders).toBe(initialRenders + 1);
    });
    it('applies active native theme CSS to shared controls and repaints without remounting', async () => {
        const { HappierPressable } = await import('@happier-dev/plugin-ui/presentation');
        const { useHappierUiTheme } = await import('@happier-dev/plugin-ui/environment');
        const { prepareThemeCss } = await import('@/theme/css/prepareThemeCss');
        const { acquireThemeCssParser } = await import('@/theme/css/cssTreeBoundary');
        await acquireThemeCssParser();
        const { lightTheme } = await import('@/theme');
        const nativeTheme = (radius: number) => ({
            ...lightTheme,
            surfaces: prepareThemeCss(`[data-surface="button"][data-part="root"] { border-radius: ${radius}px; }`).light,
        });
        const selectedTheme = nativeTheme(29);
        platformState.theme = selectedTheme;
        let mounts = 0;
        let themeRenders = 0;
        function NativeControl() {
            useHappierUiTheme();
            themeRenders += 1;
            React.useEffect(() => { mounts += 1; }, []);
            return <HappierPressable testID="native-css-button" themeSurface={{ surface: 'button', part: 'root' }}
                accessibilityRole="button" accessibilityLabel="Apply theme" onPress={() => undefined} />;
        }
        const control = <NativeControl />;
        const render = () => <AppPresentationPlatformProvider>{control}</AppPresentationPlatformProvider>;
        const screen = await renderScreen(render());
        const radius = () => resolvePressableStyle(screen.findByTestId('native-css-button')?.props.style).borderTopLeftRadius;
        expect(radius()).toBe(29);

        const rendersBeforeEqualTheme = themeRenders;
        platformState.theme = { ...selectedTheme };
        await screen.update(render());
        expect(themeRenders).toBe(rendersBeforeEqualTheme);

        platformState.theme = nativeTheme(43);
        await screen.update(render());
        expect(radius()).toBe(43);
        expect(mounts).toBe(1);
        expect(themeRenders).toBe(rendersBeforeEqualTheme + 1);
    });

    for (const [platform, minimum] of [
        ['android', 48],
        ['ios', 44],
    ] as const) {
        it(`gives the core IconButton a ${minimum}pt ${platform} touch target as its hit area, not its drawn size`, async () => {
            platformState.os = platform;

            const screen = await renderScreen(
                <AppPresentationPlatformProvider>
                    <IconButton
                        testID="root-environment-icon-button"
                        iconName="copy"
                        accessibilityLabel="Copy address"
                        onPress={() => undefined}
                    />
                </AppPresentationPlatformProvider>,
            );

            const style = resolvePressableStyle(screen.findByTestId('root-environment-icon-button')?.props.style);
            expect(style.width).toBe(28);
            expect(style.height).toBe(28);

            const area = await layoutHitArea(() => screen.findHostByTestId('root-environment-icon-button'), { width: 28, height: 28 });
            expect(area.width).toBeGreaterThanOrEqual(minimum);
            expect(area.height).toBeGreaterThanOrEqual(minimum);
        });
    }

    it('keeps the core IconButton compact on the web pointer layout', async () => {
        platformState.os = 'web';

        const screen = await renderScreen(
            <AppPresentationPlatformProvider>
                <IconButton
                    testID="root-environment-icon-button"
                    iconName="copy"
                    accessibilityLabel="Copy address"
                    onPress={() => undefined}
                />
            </AppPresentationPlatformProvider>,
        );

        const style = resolvePressableStyle(screen.findByTestId('root-environment-icon-button')?.props.style);
        expect(style.width).toBe(28);
        expect(style.height).toBe(28);

        // A precise pointer gets no touch reach: the hit area stays the compact drawn square.
        const area = await layoutHitArea(() => screen.findHostByTestId('root-environment-icon-button'), { width: 28, height: 28 });
        expect(area.width).toBe(28);
        expect(area.height).toBe(28);
    });

    it('is mounted once above the boot gate in each independently selected production root', () => {
        const rootLayout = readFileSync(join(process.cwd(), 'sources/app/_layout.tsx'), 'utf8');

        for (const [start, end, boot] of [
            ['EmbedRootLayout', 'EmbedAppBoot', 'EmbedAppBoot'],
            ['FullAppRootLayout', 'AppBoot', 'AppBoot'],
        ]) {
            const root = rootLayout.slice(
                rootLayout.indexOf(`function ${start}()`),
                rootLayout.indexOf(`function ${end}(`),
            );
            expect(root.match(/<AppPresentationPlatformProvider>/g)).toHaveLength(1);
            expect(root).toMatch(new RegExp(
                `<AppPresentationPlatformProvider>(?:(?!</AppPresentationPlatformProvider>)[\\s\\S])*`
                + `<WebCryptoStartupGate>(?:(?!</WebCryptoStartupGate>)[\\s\\S])*<${boot}(?:\\s|/|>)`,
            ));
        }
    });
    it('shares native no-drag admission between routed viewers and floating companions', () => {
        const rootLayout = readFileSync(join(process.cwd(), 'sources/app/_layout.tsx'), 'utf8');
        const runtimeMounts = readFileSync(join(process.cwd(), 'sources/components/appShell/runtime/AuthenticatedAppRuntimeMounts.tsx'), 'utf8');
        expect(/<CompanionNoDragRegionProvider>(?:(?!<\/CompanionNoDragRegionProvider>)[\s\S])*<AppBoot/.test(rootLayout)).toBe(true);
        expect(runtimeMounts.includes('<CompanionNoDragRegionProvider>')).toBe(false);
    });
});
