/** @vitest-environment jsdom */
import { describe, expect, it, vi } from 'vitest';
import Color from 'color';

import { applyGlassDocumentPresentation, shouldRevealNativeGlassCanvas } from './glassDocumentPresentation';
import { applyWebRootCanvasPresentation } from '@/theme/useWebRootCanvasPresentation';
import { glassPresetMaterials } from './glassMaterial';
import { applyThemeRuntimeSelection, type ThemeRuntimeUnistylesAdapter } from '@/theme/profiles/themeProfileRuntime';
import { darkTheme, lightTheme } from '@/theme';
import { resolveGlassSurfaceColor } from './useGlassSurfaceColor';
import { glassSurfaceTintColor, glassContentFillPaint, resolveGlassSurfaceCompositionPaint, resolveGlassSurfacePaintLayers } from './glassSurfacePaint';
import { resolveGlassSurfaceMaterial } from './glassMaterial';
import { resolveGlassCapability } from './resolveGlassCapability';
import { fixedThemePaint, tokenThemePaint } from '@/theme/profiles/themePaint';

// Only the web platform boundary is mocked; document resolution and glass paint stay real.
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

describe('live document material boundary', () => {
    it('retains the native noCoat fallback paint selection when the instance has no material backdrop', () => {
        const solid = tokenThemePaint(darkTheme, 'control.input.background');
        expect(resolveGlassSurfacePaintLayers({ solid, tint: solid, dark: true, context: {
            settings: { glassSurfaceMaterials: glassPresetMaterials('solid') }, environment: {}, web: false,
            group: 'card', nested: true, plane: false, noCoat: true, enabled: false, shellHeld: false,
            capability: 'solid', material: { blur: 'off', opacity: 1 }, inheritsTranslucentMaterial: false,
            hasNativeBackdrop: false, tintsWithoutBlur: false, panel: false,
        } }).background).toEqual(solid);
    });
    it('coats dark menus with the page and dark panels with their floating paint, each at its existing opacity', () => {
        // Owner 2026-12-03: dark menu and popover coats match the page, without the fixed-point lift. Owner 2026-12-06
        // amends it for panels only (flow sheets, dialogs): they stand one step above the card on the floating paint
        // (deploy-flow-final: 41 on a 22 page), its fixed point on the web, the paint itself natively.
        const settings = { glassSurfaceMaterials: glassPresetMaterials('auto') };
        const input = { solid: fixedThemePaint(darkTheme.colors.edge.floatingFill), page: tokenThemePaint(darkTheme, 'surface.base'),
            ink: tokenThemePaint(darkTheme, 'text.primary'), controlFill: tokenThemePaint(darkTheme, 'surface.selected'), dark: true };
        for (const web of [true, false]) {
            for (const panel of [false, true] as const) {
                const material = resolveGlassSurfaceMaterial(settings, 'floating').material;
                const result = resolveGlassSurfaceCompositionPaint({ ...input, context: {
                    settings, environment: {}, web, group: 'floating', nested: false, plane: false, noCoat: false,
                    enabled: true, shellHeld: false, capability: web ? 'webBlur' : 'blur', material,
                    inheritsTranslucentMaterial: false, hasNativeBackdrop: !web, tintsWithoutBlur: false, panel,
                } });
                if (!panel) expect(result.tint).toEqual(input.page);
                else if (web) expect(result.tint.color).not.toBe(input.page.color);
                else expect(result.tint).toEqual(input.solid);
                if (web && panel) expect(Number(/ ([\d.]+)%/.exec(result.background.color)?.[1])).toBeCloseTo(58.6);
                if (!web && panel) expect(Color(result.coat!.color).alpha()).toBeCloseTo(0.586);
            }
        }
    });
    it('keeps a solid fill direct but derives the final card coat from the real fixed-point inputs', () => {
        const theme = darkTheme;
        const input = { solid: tokenThemePaint(theme, 'control.input.background'), page: tokenThemePaint(theme, 'surface.base'),
            ink: tokenThemePaint(theme, 'text.primary'), controlFill: tokenThemePaint(theme, 'surface.selected'), dark: true };
        const context = { settings: { glassSurfaceMaterials: glassPresetMaterials('solid') }, environment: {}, web: true,
            group: 'card' as const, nested: true, plane: false, noCoat: false, enabled: true,
            capability: 'solid' as const, material: { blur: 'off' as const, opacity: 1 },
            inheritsTranslucentMaterial: false, hasNativeBackdrop: false, tintsWithoutBlur: false, panel: false as const, shellHeld: false };
        expect(resolveGlassSurfaceCompositionPaint({ ...input, context }).background).toEqual(input.solid);
        const settings = { glassSurfaceMaterials: glassPresetMaterials('everywhere') };
        const environment = { desktopWindow: true, nativeWindowMaterialLive: true };
        const material = resolveGlassSurfaceMaterial(settings, 'card', environment).material;
        const capability = resolveGlassCapability({ ...environment, settings, surfaceGroup: 'card', liquidGlassAvailable: false,
            blurAvailable: false, webBlurAvailable: true, reduceTransparency: false });
        expect(material.opacity).toBeLessThan(1);
        const coated = resolveGlassSurfaceCompositionPaint({ ...input, context: { ...context, settings, environment, material, capability } });
        expect(coated.background.color).not.toBe(input.solid.color);
        expect(coated.background.source).toEqual({ kind: 'derived',
            from: ['control.input.background', 'surface.base'] });
        expect(coated.background.color).toContain('color-mix(');
        const picture = resolveGlassSurfaceCompositionPaint({ ...input, context: { ...context, settings, material, capability,
            environment: { ...environment, atmosphereBehind: 'wallpaper', atmosphereTone: { dark: 0, light: 1, focus: 1 } } } });
        expect(picture.background.source).toEqual({ kind: 'derived',
            from: ['control.input.background', 'surface.base', 'text.primary', 'surface.selected'] });
    });
    it('derives an inner coat from both real inputs, retaining authored translucent and nested provenance', () => {
        const base = { color: '#112233', source: { kind: 'token' as const, ref: 'message.user.background' } };
        const selected = { color: 'rgba(235, 230, 225, 0.1)', source: { kind: 'token' as const, ref: 'surface.selected' } };
        expect(glassContentFillPaint(base, selected).source).toEqual({ kind: 'derived', from: ['message.user.background', 'surface.selected'] });
        expect(glassContentFillPaint({ ...base, color: 'rgba(1, 2, 3, 0.1)' }, selected).source).toEqual(base.source);
        expect(glassContentFillPaint(base, selected, { nested: true }).source)
            .toEqual({ kind: 'derived', from: ['message.user.background'] });
    });
    it('resolves live page and surface variables into the same fixed-point coat as concrete colors', () => {
        const pageVariable = '--fix-glass-page';
        const fillVariable = '--fix-glass-fill';
        const input = {
            color: `var(${fillVariable})`, page: `var(${pageVariable})`, ink: 'rgba(235, 230, 225, 0.1)',
            dark: true, group: 'card' as const,
            settings: { glassSurfaceMaterials: glassPresetMaterials('everywhere') },
            environment: { atmosphereBehind: 'wallpaper' as const },
        };
        try {
            document.documentElement.style.setProperty(pageVariable, '#141212');
            for (const fill of ['#221c1c', '#302424']) {
                document.documentElement.style.setProperty(fillVariable, fill);
                const expected = glassSurfaceTintColor({ ...input, color: fill, page: '#141212' });
                expect(expected).not.toBe(fill);
                expect(glassSurfaceTintColor(input)).toBe(expected);
            }
        } finally {
            document.documentElement.style.removeProperty(pageVariable);
            document.documentElement.style.removeProperty(fillVariable);
        }
    });

    it('keeps authored paint when either ground variable is unresolved instead of substituting page or ink', () => {
        const input = {
            ink: 'rgba(235, 230, 225, 0.1)', dark: true,
            settings: { glassSurfaceMaterials: glassPresetMaterials('everywhere') },
            environment: { atmosphereBehind: 'wallpaper' as const },
        };
        for (const group of ['card', 'floating'] as const) {
            for (const ground of [
                { color: 'var(--fix-glass-undefined)', page: '#141212' },
                { color: '#221c1c', page: 'var(--fix-glass-undefined)' },
                { color: 'var(--fix-glass-undefined)', page: 'var(--fix-glass-undefined)' },
            ]) {
                expect(glassSurfaceTintColor({ ...input, ...ground, group })).toBe(ground.color);
            }
        }
    });

    it('keeps authored web paint when no document can resolve its variables', () => {
        vi.stubGlobal('document', undefined);
        try {
            const color = 'var(--colors-edge-card-fill)';
            expect(glassSurfaceTintColor({
                color, page: '#141212', ink: 'rgba(235, 230, 225, 0.1)', dark: true, group: 'floating',
                settings: { glassSurfaceMaterials: glassPresetMaterials('everywhere') },
                environment: { atmosphereBehind: 'wallpaper' },
            })).toBe(color);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('publishes a transparent content-plane projection over atmosphere without changing the resolved surface recipe', () => {
        const doc = document.implementation.createHTMLDocument();
        for (const preset of ['solid', 'auto', 'everywhere', 'clear'] as const) {
            for (const atmosphereBehind of ['band', 'wallpaper'] as const) {
                const stop = applyGlassDocumentPresentation(doc, { glassSurfaceMaterials: glassPresetMaterials(preset) }, { atmosphereBehind, reduceTransparency: true });
                expect(doc.documentElement.style.getPropertyValue('--happier-glass-content-plane-opacity')).toBe('0%');
                expect(doc.documentElement.style.getPropertyValue('--happier-glass-content-nested-plane-opacity')).toBe('0%');
                expect(doc.documentElement.style.getPropertyValue('--happier-glass-content-opacity')).toBe('100%');
                stop();
                expect(doc.documentElement.style.getPropertyValue('--happier-glass-content-plane-opacity')).toBe('');
            }
        }
    });
    it('resolves an authored web field variable before alpha inspection and keeps solid and translucent authoring exact', () => {
        const variable = '--colors-input-background';
        const color = `var(${variable})`;
        const ink = 'rgba(235, 230, 225, 0.1)';
        const before = document.documentElement.style.getPropertyValue(variable);
        const settings = { glassSurfaceMaterials: glassPresetMaterials('everywhere') };
        const environment = { desktopWindow: true, nativeWindowMaterialLive: true };
        try {
            document.documentElement.style.setProperty(variable, '#171515');
            expect(resolveGlassSurfaceColor(color, 'floating', settings, environment, true, true, ink)).toBe(ink);
            expect(resolveGlassSurfaceColor(color, 'floating', settings, { ...environment, reduceTransparency: true }, true, true, ink)).toBe(color);
            expect(resolveGlassSurfaceColor(color, 'floating', settings, environment, false, true, ink)).toBe(color);
            document.documentElement.style.setProperty(variable, 'rgba(23, 21, 21, 0.07)');
            expect(resolveGlassSurfaceColor(color, 'floating', settings, environment, true, true, ink)).toBe(color);
            document.documentElement.style.removeProperty(variable);
            expect(resolveGlassSurfaceColor(color, 'floating', settings, environment, true, true, ink)).toBe(color);
        } finally {
            if (before) document.documentElement.style.setProperty(variable, before);
            else document.documentElement.style.removeProperty(variable);
        }
    });
    it('keeps native backing visible when the real profile owner applies a web theme', () => {
        const doc = document.implementation.createHTMLDocument();
        doc.body.innerHTML = '<div id="root"></div>';
        const canvas = [doc.documentElement, doc.body, doc.getElementById('root')!];
        const stop = applyWebRootCanvasPresentation(doc, 'transparent');
        const registered: Record<'light' | 'dark', ReturnType<ThemeRuntimeUnistylesAdapter['getTheme']>> = { light: lightTheme, dark: darkTheme };
        // Model only Unistyles/SystemUI's DOM adapters; the profile and material owners stay real.
        applyThemeRuntimeSelection({
            platform: 'web', themePreference: 'dark', systemTheme: 'light',
            themeProfiles: { profiles: [], activeProfileIds: { light: null, dark: null } },
            unistylesRuntime: {
                getTheme: name => registered[name],
                updateTheme: (name, update) => { registered[name] = update(registered[name]); },
                setTheme: () => {}, setAdaptiveThemes: () => {},
                setRootViewBackgroundColor: color => { doc.documentElement.style.backgroundColor = color; },
            },
            setSystemBackgroundColor: color => { doc.body.style.backgroundColor = color; },
            recordBreadcrumb: () => {},
        });
        expect(canvas.map(node => node.style.backgroundColor)).toEqual(['transparent', 'transparent', 'transparent']);
        stop();
    });
    it('reveals native material only after application succeeds, restoring original canvas on flatten/unmount', () => {
        const doc = document.implementation.createHTMLDocument();
        doc.body.innerHTML = '<div id="root"></div>';
        const canvas = [doc.documentElement, doc.body, doc.getElementById('root')!];
        canvas.forEach(node => { node.style.backgroundColor = 'rgb(12, 14, 16)'; });
        const paint = (environment: Parameters<typeof shouldRevealNativeGlassCanvas>[0]) => applyWebRootCanvasPresentation(doc,
            shouldRevealNativeGlassCanvas(environment) ? 'transparent' : 'rgb(12, 14, 16)');
        const unavailable = paint({ desktopWindow: true, nativeWindowMaterialLive: false });
        expect(doc.body.style.backgroundColor).toBe('rgb(12, 14, 16)');
        unavailable();
        const live = paint({ desktopWindow: true, nativeWindowMaterialLive: true });
        expect(canvas.map(node => node.style.backgroundColor)).toEqual(['transparent', 'transparent', 'transparent']);
        live();
        expect(canvas.map(node => node.style.backgroundColor)).toEqual(['rgb(12, 14, 16)', 'rgb(12, 14, 16)', 'rgb(12, 14, 16)']);
        const reduced = paint({ desktopWindow: true, nativeWindowMaterialLive: true, reduceTransparency: true });
        expect(doc.body.style.backgroundColor).toBe('rgb(12, 14, 16)');
        reduced();
    });

    it('restores absent inline paint and an existing important background after a mounted canvas update', () => {
        const doc = document.implementation.createHTMLDocument();
        doc.body.innerHTML = '<div id="root"></div>';
        doc.documentElement.style.setProperty('background-color', 'red', 'important');
        const stop = applyWebRootCanvasPresentation(doc, darkTheme.colors.background.canvas);
        const background = Color(darkTheme.colors.background.canvas).rgb().string();
        expect([doc.documentElement, doc.body, doc.getElementById('root')!].map(node => node.style.backgroundColor))
            .toEqual([background, background, background]);
        stop();
        expect(doc.documentElement.style.getPropertyValue('background-color')).toBe('red');
        expect(doc.documentElement.style.getPropertyPriority('background-color')).toBe('important');
        expect(doc.body.style.getPropertyValue('background-color')).toBe('');
        expect(doc.getElementById('root')!.style.getPropertyValue('background-color')).toBe('');
    });

    it('publishes exact zero-opacity custom values and avoids a second nested coat', () => {
        const doc = document.implementation.createHTMLDocument();
        const stop = applyGlassDocumentPresentation(doc, {
            glassSurfaceMaterials: { ...glassPresetMaterials('everywhere'), content: { blur: 'strong', opacity: 0 } },
        }, { desktopWindow: true, nativeWindowMaterialLive: true });
        expect(doc.documentElement.style.getPropertyValue('--happier-glass-content-opacity')).toBe('0%');
        expect(doc.documentElement.style.getPropertyValue('--happier-glass-content-nested-opacity')).toBe('0%');
        expect(doc.documentElement.style.getPropertyValue('--happier-glass-content-blur')).toBe('24px');
        stop();
        expect(doc.documentElement.style.getPropertyValue('--happier-glass-content-opacity')).toBe('');
    });
});
