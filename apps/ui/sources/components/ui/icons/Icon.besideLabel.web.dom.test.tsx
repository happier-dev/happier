/**
 * @vitest-environment jsdom
 */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const platformState = vi.hoisted(() => ({
    os: 'web' as 'web' | 'ios' | 'android',
}));

const renderedSvgState = vi.hoisted(() => ({
    props: null as Record<string, unknown> | null,
    widths: new Map<string, unknown>(),
}));

vi.unmock('@/components/ui/icons/Icon');

// Exercise the generated registries and third-party glyphs through the real Icon owner.
// Only the native SVG boundary below is substituted for a DOM rendering surface.
vi.unmock('./iconRegistry.generated');
vi.unmock('./iconRegistryHuge.generated');

// SVG is the third-party render boundary; preserve the props it receives while mapping its
// React Native testID to a real DOM selector for the web assertion.
vi.mock('react-native-svg', async () => {
    const ReactModule = await import('react');
    const Svg = (props: Record<string, unknown>) => {
        renderedSvgState.props = props;
        if (typeof props.testID === 'string') renderedSvgState.widths.set(props.testID, props.width);
        // React Native SVG's style arrays are native inputs. This stand-in renders the accessibility props only.
        const { testID, children, style: _style, ...svgProps } = props;
        return ReactModule.createElement('svg', {
            ...svgProps,
            'data-testid': testID,
        }, children as React.ReactNode);
    };
    return {
        default: Svg,
        Svg,
        Path: 'path',
        G: 'g',
        Circle: 'circle',
        Rect: 'rect',
        Line: 'line',
    };
});

vi.mock('react-native', async () => {
    const ReactModule = await import('react');
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const View = (props: Record<string, unknown>) => {
        const { children, ...viewProps } = props;
        return ReactModule.createElement(
            platformState.os === 'web' ? 'div' : 'View',
            viewProps,
            children as React.ReactNode,
        );
    };
    const base = await createReactNativeWebMock({ View });
    return {
        ...base,
        Platform: {
            ...base.Platform,
            get OS() {
                return platformState.os;
            },
        },
    };
});

const textScaleState = vi.hoisted(() => ({ uiFontScale: 1 }));

// The in-app text size is a device-local setting; the store read is the boundary the scale comes through.
vi.mock('@/sync/store/settingsReadHooks', () => ({
    useLocalSetting: (key: string) => (key === 'uiFontScale' ? textScaleState.uiFontScale : null),
}));

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock({
        theme: {
            colors: {
                text: { secondary: '#666' },
            },
        },
    });
});

async function renderIcons(node: React.ReactNode): Promise<Map<string, unknown>> {
    const { preloadPhosphorIconRegistry } = await import('./resolvePhosphorIconGlyph');
    await preloadPhosphorIconRegistry();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    renderedSvgState.widths.clear();
    await act(async () => { root.render(<>{node}</>); });
    await act(async () => root.unmount());
    return new Map(renderedSvgState.widths);
}

describe('Icon beside a label', () => {
    // The first render cold-loads the glyph registries; on a busy host that alone outlasts a test's own budget.
    beforeAll(async () => {
        const { preloadPhosphorIconRegistry } = await import('./resolvePhosphorIconGlyph');
        await preloadPhosphorIconRegistry();
        await import('./Icon');
        await import('./IconsBesideLabel');
        const { setIconFamily } = await import('./iconFamily');
        setIconFamily('hugeicons');
        const { Icon } = await import('./Icon');
        await renderIcons(<Icon name="laptop" size={20} testID="warm" />);
    }, 180_000);

    beforeEach(async () => {
        platformState.os = 'web';
        textScaleState.uiFontScale = 1;
        const { setIconFamily } = await import('./iconFamily');
        setIconFamily('hugeicons');
    });

    afterEach(() => {
        document.body.replaceChildren();
    });

    it.each([1, 1.5, 2])('draws an icon beside a label at %sx its resting size, while a standalone icon keeps its size', async (textScale) => {
        const { Icon } = await import('./Icon');
        const { IconsBesideLabel } = await import('./IconsBesideLabel');
        textScaleState.uiFontScale = textScale;
        const widths = await renderIcons(<>
            <IconsBesideLabel><Icon name="laptop" size={20} testID="beside" /></IconsBesideLabel>
            <Icon name="laptop" size={20} testID="standalone" />
        </>);
        expect(Number(widths.get('beside'))).toBe(20 * textScale);
        expect(Number(widths.get('standalone'))).toBe(20);
    });

    it('changes nothing at the default text size', async () => {
        const { Icon } = await import('./Icon');
        const { IconsBesideLabel } = await import('./IconsBesideLabel');
        const widths = await renderIcons(<IconsBesideLabel><Icon name="laptop" size={20} testID="beside" /></IconsBesideLabel>);
        expect(Number(widths.get('beside'))).toBe(20);
    });
});
