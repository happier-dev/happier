import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { darkTheme, lightTheme } from '@/theme';

import { SurfaceRim } from './SurfaceRim';

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' });
});

type Screen = Awaited<ReturnType<typeof renderScreen>>;
type Drawn = Readonly<{ boxShadow?: string; borderColor?: string; borderRadius?: number; position?: string }>;

/** The rim's one view, its style flattened. */
function drawnRim(screen: Screen): Drawn | null {
    const views = screen.findAll((node) => String(node.type) === 'View' && node.props.pointerEvents === 'none');
    if (views.length === 0) return null;
    const flatten = (style: unknown): Drawn => Array.isArray(style)
        ? Object.assign({}, ...style.map(flatten))
        : (style && typeof style === 'object' ? style : {}) as Drawn;
    return flatten(views[0]!.props.style);
}

describe('SurfaceRim', () => {
    it('draws a light floating surface\'s rim inside its hairline, over its whole box, at its radius', async () => {
        const screen = await renderScreen(<SurfaceRim role="floating" radius={12} border="modal" theme={lightTheme} />);
        const rim = drawnRim(screen);
        expect(rim).toMatchObject({ boxShadow: lightTheme.colors.edge.floatingRim, borderColor: lightTheme.colors.border.modal, borderRadius: 12 });
    });

    it('lights a dark floating surface\'s hairline itself, so its top and bottom read as one line, not a border with a rim line under it', async () => {
        const screen = await renderScreen(<SurfaceRim role="floating" radius={12} border="modal" theme={darkTheme} />);
        const rim = drawnRim(screen)!;
        // The hairline is an inset ring in the same paint list, under the rim's lines, so they share its pixel rows.
        expect(rim.borderColor).toBeUndefined();
        expect(rim.boxShadow!.startsWith(darkTheme.colors.edge.floatingRim!)).toBe(true);
        expect(rim.boxShadow!.endsWith(`${darkTheme.colors.border.modal}`)).toBe(true);
        expect(rim.boxShadow).toMatch(/inset 0 0 0 [\d.]+px /);
        expect(rim.borderRadius).toBe(12);
    });

    it('catches the light at the bottom for a surface flush against the top of the screen', async () => {
        const screen = await renderScreen(<SurfaceRim role="floating" radius={12} border={null} anchor="bottom-left" theme={darkTheme} />);
        const flipped = drawnRim(screen)!.boxShadow!;
        // The brighter line moves to the bottom edge and the quieter one to the top.
        expect(flipped).toContain('inset 0 -1px 0');
        expect(flipped.indexOf('inset 0 -1px 0')).toBeLessThan(flipped.indexOf('inset 0 1px 0'));
    });

    it('gives the composer the white top rim on light only, and draws nothing where a role stands on the flat edge', async () => {
        const light = await renderScreen(<SurfaceRim role="composer" radius={16} border={null} theme={lightTheme} />);
        expect(drawnRim(light)?.boxShadow).toBe(lightTheme.colors.edge.composerRim);
        for (const [role, theme] of [['card', darkTheme], ['card', lightTheme], ['composer', darkTheme]] as const) {
            const screen = await renderScreen(<SurfaceRim role={role} radius={16} border="surface" theme={theme} />);
            expect(drawnRim(screen)).toBeNull();
        }
    });
});
