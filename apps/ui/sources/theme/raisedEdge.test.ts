import Color from 'color';
import { describe, expect, it } from 'vitest';

import { darkTheme, lightTheme } from './index';
import { resolveThemeProfile } from './profiles/resolveThemeProfile';
import type { ThemeProfileV1 } from './profiles/themeProfileTypes';
import { compositeRaisedEdgeColor, resolveNavigationSelectedFill } from './raisedEdge';

const alpha = (color: string) => Color(color).alpha();
const luminance = (color: string, over: string) => Color(compositeRaisedEdgeColor(over, color)).luminosity();

function profile(mode: 'light' | 'dark', overrides: Record<string, string>): ThemeProfileV1 {
    return {
        schemaVersion: 1,
        id: `edge-${mode}-${Object.keys(overrides).join('-')}`,
        name: 'Edge',
        createdAt: '2026-10-07T00:00:00.000Z',
        updatedAt: '2026-10-07T00:00:00.000Z',
        base: { light: 'light', dark: 'dark' },
        overrides: { light: mode === 'light' ? overrides : {}, dark: mode === 'dark' ? overrides : {} },
    };
}

describe('raised edge colours', () => {
    it('confines the surface finish to a short band at one edge, leaving the middle of a tall surface flat', () => {
        // The ink alpha the finish paints at y px down a surface `height` px tall, as both renderers draw it.
        const alphaAt = (gradient: NonNullable<typeof lightTheme.colors.edge.finishGradient>, y: number, height: number) => {
            const band = gradient.band;
            const from = band ? (band.edge === 'top' ? 0 : height - band.height) : 0;
            const span = band ? band.height : height;
            const t = (y - from) / span;
            if (t < 0 || t > 1) return 0;
            const [a, b] = gradient.locations;
            const k = Math.min(1, Math.max(0, (t - a) / (b - a)));
            return alpha(gradient.colors[0]) * (1 - k) + alpha(gradient.colors[1]) * k;
        };
        for (const theme of [lightTheme, darkTheme]) {
            const finish = theme.colors.edge.finishGradient!;
            for (let y = 60; y <= 540; y += 10) expect(alphaAt(finish, y, 600), `${theme.dark ? 'dark' : 'light'} at ${y}px`).toBe(0);
            // Light shades its bottom edge; dark lights its top edge.
            const edge = theme.dark ? 0 : 600;
            expect(alphaAt(finish, edge, 600)).toBeGreaterThan(0);
            expect(alphaAt(finish, 600 - edge, 600)).toBe(0);
        }
    });
    it('derives one translucent ink overlay independent of the surface underneath', () => {
        const light = lightTheme.colors.edge.finishGradient;
        const dark = darkTheme.colors.edge.finishGradient;
        expect(light?.colors.map(alpha)).toEqual([0, 0.024]);
        expect(dark?.colors.map(alpha)).toEqual([0.025, 0]);
        expect(lightTheme.colors.edge.primaryFinishGradient?.colors.map(alpha)).toEqual([0.14, 0]);
        expect(darkTheme.colors.edge.primaryFinishGradient?.colors.map(alpha)).toEqual([0, 0.025 * (8 / 3)]);
        expect(lightTheme.colors.edge.secondaryFinishGradient?.colors.map(alpha)).toEqual([0, 0.025]);
        expect(darkTheme.colors.edge.secondaryFinishGradient?.colors.map(alpha)).toEqual([0.025 * (8 / 9), 0]);
        for (const theme of [lightTheme, darkTheme]) {
            const fills = theme.colors.button.primary.gradient?.colors ?? [theme.colors.button.primary.background];
            for (const fill of fills) {
                for (const stop of theme.colors.edge.primaryFinishGradient!.colors) {
                    const paint = compositeRaisedEdgeColor(fill, stop);
                    expect(Color(paint).contrast(Color(theme.colors.button.primary.tint))).toBeGreaterThanOrEqual(4.5);
                }
            }
        }
        // A glass coat keeps the backdrop: the finish adds low-alpha ink, never an opaque fill.
        const glass = 'rgba(240, 240, 240, 0.3)';
        expect(alpha(compositeRaisedEdgeColor(glass, light!.colors[1]))).toBeCloseTo(0.317, 3);
        expect(alpha(compositeRaisedEdgeColor(glass, dark!.colors[0]))).toBeCloseTo(0.025 + 0.3 * (1 - 0.025), 2);
    });

    it('keeps the dark finish in the card surface hue with only a small lift over Flat', () => {
        const tinted = resolveThemeProfile({ mode: 'dark', profile: profile('dark', { 'surface.base': '#251C16', 'text.primary': '#A9B1D6' }) });
        for (const theme of [darkTheme, tinted]) {
            const surface = Color(theme.colors.edge.cardFill);
            const ink = Color(theme.colors.effect.surfaceFinish);
            // A near-neutral surface has no stable hue at 8-bit precision; its ink only has to stay as neutral.
            if (surface.saturationl() >= 5) expect(ink.hue()).toBeCloseTo(surface.hue(), -1);
            // The owner rounds the ink to 8-bit channels, which moves low saturation slightly.
            expect(Math.abs(ink.saturationl() - surface.saturationl())).toBeLessThan(1.5);
            expect(ink.lightness()).toBeCloseTo(80, 0);
            expect(ink.alpha()).toBe(0.025);
            const [r, g, b] = Color(compositeRaisedEdgeColor(theme.colors.edge.cardFill, theme.colors.edge.finishGradient!.colors[0])).rgb().array();
            // The finish keeps the surface's own channel lean (warm stays warm, cool stays cool).
            const lean = surface.rgb().array();
            expect(Math.sign(r! - b!)).toBeOneOf([0, Math.sign(lean[0]! - lean[2]!)]);
            const baseChannels = surface.rgb().array();
            for (const [index, channel] of [r!, g!, b!].entries()) {
                expect(channel - baseChannels[index]!).toBeLessThanOrEqual(4);
            }
        }
    });

    it('keeps existing paint exact when finish strength is transparent and honors profile ink without clamping', () => {
        const flat = resolveThemeProfile({ mode: 'light', profile: profile('light', { 'effect.surfaceFinish': 'transparent' }) });
        expect(flat.colors.edge.finishGradient).toBeNull();
        expect(flat.colors.edge.cardFinishGradient).toBeNull();
        expect(flat.colors.edge.primaryFinishGradient).toBeNull();
        expect(flat.colors.edge.secondaryFinishGradient).toBeNull();
        const { finishGradient, cardFinishGradient, primaryFinishGradient, secondaryFinishGradient, ...existingPaint } = flat.colors.edge;
        const { finishGradient: ignoredFinish, cardFinishGradient: ignoredCard, primaryFinishGradient: ignoredPrimary, secondaryFinishGradient: ignoredSecondary, ...oldPaint } = lightTheme.colors.edge;
        expect(existingPaint).toEqual(oldPaint);
        const strong = resolveThemeProfile({ mode: 'light', profile: profile('light', { 'effect.surfaceFinish': 'rgba(122, 162, 247, 0.5)' }) });
        expect(strong.colors.edge.finishGradient?.colors[1]).toBe('rgba(122, 162, 247, 0.5)');
        const darkStrong = resolveThemeProfile({ mode: 'dark', profile: profile('dark', { 'effect.surfaceFinish': 'rgba(122, 162, 247, 0.5)' }) });
        expect(darkStrong.colors.edge.finishGradient?.colors[0]).toBe('rgba(122, 162, 247, 0.5)');
        expect(darkStrong.colors.edge.secondaryFinishGradient?.colors.map(alpha)).toEqual([0.5 * (8 / 9), 0]);
        const darkFlat = resolveThemeProfile({ mode: 'dark', profile: profile('dark', { 'effect.surfaceFinish': 'transparent' }) });
        const { finishGradient: darkFinish, cardFinishGradient: darkCardFinish, primaryFinishGradient: darkPrimary, secondaryFinishGradient: darkSecondary, ...darkExistingPaint } = darkFlat.colors.edge;
        const { finishGradient: oldDarkFinish, cardFinishGradient: oldDarkCardFinish, primaryFinishGradient: oldDarkPrimary, secondaryFinishGradient: oldDarkSecondary, ...darkOldPaint } = darkTheme.colors.edge;
        expect([darkFinish, darkCardFinish, darkPrimary, darkSecondary]).toEqual([null, null, null, null]);
        expect(darkExistingPaint).toEqual(darkOldPaint);
    });

    it('composites the edge ink over the border as the eye sees it', () => {
        // white 6% over white 9% is one white at 1 - 0.94 × 0.91.
        expect(compositeRaisedEdgeColor('rgba(255,255,255,0.09)', 'rgba(255,255,255,0.06)')).toBe('rgba(255, 255, 255, 0.145)');
        // A transparent border leaves the ink alone; an unreadable border keeps the border.
        expect(compositeRaisedEdgeColor('transparent', 'rgba(0,0,0,0.04)')).toBe('rgba(0, 0, 0, 0.04)');
        expect(compositeRaisedEdgeColor('var(--x)', 'rgba(0,0,0,0.04)')).toBe('var(--x)');
    });

    it('raises every border role brighter on dark and darker on light, on the theme\'s own ground', () => {
        const darkGround = darkTheme.colors.surface.base;
        const lightGround = lightTheme.colors.surface.base;
        for (const role of ['default', 'surface', 'strong', 'modal'] as const) {
            expect(luminance(darkTheme.colors.edge[role], darkGround)).toBeGreaterThan(luminance(darkTheme.colors.border[role], darkGround));
            expect(luminance(lightTheme.colors.edge[role], lightGround)).toBeLessThan(luminance(lightTheme.colors.border[role], lightGround));
        }
        // A light sheet's ink border carries a visible lip.
        expect(alpha(lightTheme.colors.edge.surface)).toBeGreaterThan(alpha(lightTheme.colors.border.surface));
        // Dark controls stand on the raised surface (the card step); light ones on paper, the page lifted toward white.
        expect(darkTheme.colors.edge.fill).not.toBe(darkTheme.colors.surface.base);
        expect(Color(lightTheme.colors.edge.fill).hex()).toBe('#FFFFFF');
    });

    // Owner 2026-12-11: the rim is light caught inside the edge. Dark lights the top more than the bottom; light draws a
    // white top rim on floating surfaces and the composer only, so light controls and rows stay as they were.
    it('lights a rim\'s top line above its bottom on dark, and gives light a white top rim only where something floats', () => {
        const insetLines = (rim: string | null) => [...(rim ?? '').matchAll(/inset 0 (-?\d+)px 0 (rgba\([^)]*\))/g)]
            .map(([, y, color]) => ({ y: Number(y), alpha: Color(color).alpha(), white: Color(color).rgb().array().slice(0, 3).every(channel => channel === 255) }));
        for (const rim of [darkTheme.colors.edge.floatingRim, darkTheme.colors.edge.controlRim]) {
            const [top, bottom] = insetLines(rim);
            expect(top!.y).toBeGreaterThan(0);
            expect(bottom!.y).toBeLessThan(0);
            expect(top!.alpha).toBeGreaterThan(bottom!.alpha);
        }
        // A floating surface's rim is stronger than a control's; a selected row carries one quiet top line.
        expect(insetLines(darkTheme.colors.edge.floatingRim)[0]!.alpha).toBeGreaterThan(insetLines(darkTheme.colors.edge.controlRim)[0]!.alpha);
        expect(insetLines(darkTheme.colors.edge.selectedRowRim)).toHaveLength(1);
        expect(darkTheme.colors.edge.composerRim).toBeNull();
        for (const rim of [lightTheme.colors.edge.floatingRim, lightTheme.colors.edge.composerRim]) {
            expect(insetLines(rim)[0]).toMatchObject({ white: true });
        }
        expect(lightTheme.colors.edge.controlRim).toBeNull();
        expect(lightTheme.colors.edge.selectedRowRim).toBeNull();
    });

    it('steps dark cards and floating surfaces up in the page\'s neutral hue, cards at the authored raised surface', () => {
        const card = Color(darkTheme.colors.edge.cardFill);
        const floating = Color(darkTheme.colors.edge.floatingFill);
        // Page #212120 → card #2A2A29: a step of light in a faint-warm neutral (blue one step under red and green)
        // (owner 2026-12-10; the red-leaning #191717 → #221C1C ramp read muddy).
        expect(card.rgb().string()).toBe(Color(darkTheme.colors.surface.elevated).rgb().string());
        for (const fill of [card, floating]) {
            const [r, g, b] = fill.rgb().array();
            expect(r).toBeGreaterThanOrEqual(g!);
            expect(g).toBeGreaterThanOrEqual(b!);
            expect(r! - b!).toBeLessThanOrEqual(2); // never red-leaning
        }
        // A near-neutral fill has no stable hue at 8-bit precision; the channel order above keeps it in the card's family.
        if (card.saturationl() >= 5) expect(floating.hue()).toBeCloseTo(card.hue(), 0);
        expect(floating.lightness() - card.lightness()).toBeGreaterThan(1.5);
        expect(floating.lightness() - card.lightness()).toBeLessThan(4);
    });
    it('layers dark surfaces by small steps of light — navigation < page < card < composer < floating, the page standing above the navigation plane as it does on light — and keeps floating surfaces on the page paper on light', () => {
        const step = (color: string) => luminance(color, darkTheme.colors.surface.base);
        expect(step(darkTheme.colors.surface.base)).toBeGreaterThan(step(darkTheme.colors.background.canvas));
        expect(luminance(lightTheme.colors.surface.base, lightTheme.colors.surface.base)).toBeGreaterThan(luminance(lightTheme.colors.background.canvas, lightTheme.colors.surface.base));
        expect(step(darkTheme.colors.edge.cardFill)).toBeGreaterThan(step(darkTheme.colors.surface.base));
        expect(step(darkTheme.colors.glass.composerSurface)).toBeGreaterThan(step(darkTheme.colors.edge.cardFill));
        expect(step(darkTheme.colors.edge.floatingFill)).toBeGreaterThan(step(darkTheme.colors.glass.composerSurface));
        // A raised control (segmented thumb, chip, field) stands on the floating step, never at the card it sits on
        // (owner 2026-12-11).
        expect(darkTheme.colors.edge.fill).toBe(darkTheme.colors.edge.floatingFill);
        expect(darkTheme.colors.segmentedControl.activeBackground.toLowerCase()).toBe(Color(darkTheme.colors.edge.floatingFill).hex().toLowerCase());
        // A selected row on the navigation plane takes that raised step too, above the cards; light keeps its elevated surface.
        expect(step(resolveNavigationSelectedFill(darkTheme.colors, true))).toBeGreaterThan(step(darkTheme.colors.edge.cardFill));
        expect(resolveNavigationSelectedFill(lightTheme.colors, false)).toBe(lightTheme.colors.surface.elevated);
        // Light cards, controls and floating surfaces are one paper, never darker than the page (a white page stays white).
        expect(luminance(lightTheme.colors.edge.floatingFill, lightTheme.colors.surface.base)).toBeGreaterThanOrEqual(Color(lightTheme.colors.surface.base).luminosity());
        expect(lightTheme.colors.edge.floatingFill).toBe(lightTheme.colors.edge.cardFill);
    });

    it('re-derives a theme profile\'s edges from its own ink and borders, and keeps an ink the profile set', () => {
        const tinted = resolveThemeProfile({ mode: 'dark', profile: profile('dark', { 'text.primary': '#A9B1D6', 'border.strong': 'rgba(122,162,247,0.20)' }) });
        expect(tinted.colors.effect.surfaceHighlight).toBe('rgba(169, 177, 214, 0.06)');
        expect(tinted.colors.edge.strong).toBe(compositeRaisedEdgeColor('rgba(122,162,247,0.20)', 'rgba(169, 177, 214, 0.06)'));

        const flat = resolveThemeProfile({ mode: 'light', profile: profile('light', { 'effect.surfaceHighlight': 'transparent' }) });
        expect(flat.colors.effect.surfaceHighlight).toBe('transparent');
        expect(flat.colors.edge.strong).toBe(compositeRaisedEdgeColor(flat.colors.border.strong, 'transparent'));
    });
});

// W3 (owner R6-1, plan P7): light in-flow cards carry the faintest trace of each cue; controls, floating
// surfaces, the composer and every dark value keep their own treatment.
describe('W3 light card material', () => {
    const inkAt = (theme: typeof lightTheme, a: number) => {
        const [r, g, b] = Color(theme.colors.text.primary).rgb().array();
        return `rgba(${r}, ${g}, ${b}, ${a})`;
    };
    const bottomAlpha = (gradient: { colors: readonly [string, string] } | null | undefined) => (gradient ? alpha(gradient.colors[1]) : null);

    it('grounds a light card on the page with paper, a foot band and a lip, leaving controls and floating surfaces on their own treatment', () => {
        // Fill: paper, the page lifted toward white (a white page stays white).
        expect(Color(lightTheme.colors.edge.cardFill).hex()).toBe('#FFFFFF');
        // Foot band: the card finish at 0.6%; floating surfaces and the composer keep the theme finish (2.4%).
        expect(bottomAlpha(lightTheme.colors.edge.cardFinishGradient)).toBe(0.006);
        expect(lightTheme.colors.edge.cardFinishGradient?.band).toEqual({ edge: 'bottom', height: 32 });
        expect(bottomAlpha(lightTheme.colors.edge.finishGradient)).toBe(0.024);
        // Lip: 1.2% ink over the card's 8% hairline; a control keeps its 4% edge.
        expect(lightTheme.colors.edge.surface).toBe(compositeRaisedEdgeColor(lightTheme.colors.border.surface, inkAt(lightTheme, 0.012)));
        expect(lightTheme.colors.edge.strong).toBe(compositeRaisedEdgeColor(lightTheme.colors.border.strong, inkAt(lightTheme, 0.04)));
        // Floating surfaces keep one paper with the card.
        expect(lightTheme.colors.edge.floatingFill).toBe(lightTheme.colors.edge.cardFill);
    });

    it('keeps every dark card value, and scales a profile\'s own finish and edge ink for its light cards', () => {
        expect(darkTheme.colors.edge.cardFinishGradient).toEqual(darkTheme.colors.edge.finishGradient);
        expect(darkTheme.colors.edge.surface).toBe(compositeRaisedEdgeColor(darkTheme.colors.border.surface, darkTheme.colors.effect.surfaceHighlight));
        expect(darkTheme.colors.edge.cardFill).toBe(Color(darkTheme.colors.surface.elevated).rgb().string());

        const strong = resolveThemeProfile({ mode: 'light', profile: profile('light', { 'effect.surfaceFinish': 'rgba(122, 162, 247, 0.048)' }) });
        expect(bottomAlpha(strong.colors.edge.finishGradient)).toBe(0.048);
        expect(bottomAlpha(strong.colors.edge.cardFinishGradient)).toBeCloseTo(0.012, 6);
        const flat = resolveThemeProfile({ mode: 'light', profile: profile('light', { 'effect.surfaceFinish': 'transparent' }) });
        expect(flat.colors.edge.cardFinishGradient).toBeNull();
        const tinted = resolveThemeProfile({ mode: 'light', profile: profile('light', { 'surface.base': '#F6F1E7', 'text.primary': '#3B2F2F' }) });
        // A tinted page keeps its hue in its paper: lighter than the page, still warm.
        const paper = Color(tinted.colors.edge.cardFill);
        expect(paper.luminosity()).toBeGreaterThan(Color('#F6F1E7').luminosity());
        const [pr, pg, pb] = paper.rgb().array();
        expect(pr).toBeGreaterThanOrEqual(pg!);
        expect(pg).toBeGreaterThanOrEqual(pb!);
        // A white page stays white.
        const white = resolveThemeProfile({ mode: 'light', profile: profile('light', { 'surface.base': '#FFFFFF' }) });
        expect(Color(white.colors.edge.cardFill).hex()).toBe('#FFFFFF');
    });
});
