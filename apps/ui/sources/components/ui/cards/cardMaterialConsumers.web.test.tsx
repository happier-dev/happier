import Color from 'color';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flattenTestStyle, renderScreen, standardCleanup } from '@/dev/testkit';
import { SurfaceCard } from './SurfaceCard';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
import { GlassMaterialSettingsProvider } from '@/components/ui/glass/useGlassMaterialSettings';
import { GlassRuntimeEnvironmentProvider } from '@/components/ui/glass/glassRuntimeEnvironment';
import { glassPresetMaterials } from '@/components/ui/glass/glassMaterial';
import { GlassSurface } from '@/components/ui/glass/GlassSurface';
import { lightTheme } from '@/theme';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
afterEach(standardCleanup);

function scene(children: React.ReactNode, atmosphereBehind: 'wallpaper' | 'none') {
    return <GlassMaterialSettingsProvider value={{ glassSurfaceMaterials: glassPresetMaterials('auto') }}>
        <GlassRuntimeEnvironmentProvider value={{ atmosphereBehind }}>
            <GlassSurface surfaceGroup="content" finishRole={null}>{children}</GlassSurface>
        </GlassRuntimeEnvironmentProvider>
    </GlassMaterialSettingsProvider>;
}

describe('in-flow Elements material', () => {
    it.each([
        ['Home card', <SurfaceCard testID="card">Home content</SurfaceCard>],
        ['settings sheet', <ListPresentationProvider value="page"><ItemGroup title="Preferences">Settings content</ItemGroup></ListPresentationProvider>],
        ['grouped sheet', <ItemGroup title="Drafts">Draft content</ItemGroup>],
        ['widget frame', <WidgetFrame testID="widget" title="Notes" frameStyle="card" placement="home" body={{ kind: 'content', children: 'Widget content' }} />],
    ])('paints the %s opaque in the page and leaves the frost over a picture to the page', async (_name, content) => {
        const screen = await renderScreen(scene(content, 'wallpaper'));
        const frosted = () => screen.findAll(node => typeof node.type === 'string'
            && typeof flattenTestStyle(node.props.style)?.backdropFilter === 'string'
            && flattenTestStyle(node.props.style).backdropFilter !== 'none');
        // An Element that scrolls with the page has no blur of its own: a neighbour's colour showed at its edges.
        const cardFills = () => screen.findAll(node => typeof node.type === 'string' && node.props.dataSet?.happyGlassBackdrop === 'true')
            .map(node => String(flattenTestStyle(node.props.style).backgroundColor))
            .filter(fill => !fill.includes('var(') && Color(fill).hexa() === Color(lightTheme.colors.edge.cardFill).hexa());
        expect(frosted()).toHaveLength(1);
        expect(String(flattenTestStyle(frosted()[0]!.props.style).backgroundColor)).toContain('--happier-glass-content-background-color');
        expect(cardFills()).toHaveLength(1);
        await screen.update(scene(content, 'none'));
        expect(frosted()).toHaveLength(0);
        expect(cardFills()).toHaveLength(1);
    });
    it('inherits one coat and finish when a Home card contains another card', async () => {
        const screen = await renderScreen(scene(<SurfaceCard><SurfaceCard>Retained nested content</SurfaceCard></SurfaceCard>, 'wallpaper'));
        expect(screen.findAll(node => typeof node.type === 'string'
            && typeof flattenTestStyle(node.props.style)?.backdropFilter === 'string'
            && flattenTestStyle(node.props.style).backdropFilter !== 'none')).toHaveLength(1);
        expect(screen.findAll(node => typeof node.type === 'string'
            && typeof flattenTestStyle(node.props.style)?.backgroundImage === 'string')).toHaveLength(1);
        expect(screen.getTextContent()).toContain('Retained nested content');
    });
});
