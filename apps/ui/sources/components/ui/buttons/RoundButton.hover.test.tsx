import Color from 'color';
import React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';

import { flattenTestStyle, renderScreen } from '@/dev/testkit';
import { darkTheme, lightTheme } from '@/theme';
import { fixedThemePaint } from '@/theme/profiles/themePaint';

import { RoundButton } from './RoundButton';
import { resolveRoundButtonPaint, type RoundButtonDisplay } from './roundButtonPaint';

const INK_DISPLAYS = ['secondary', 'destructive', 'ghost'] as const satisfies readonly RoundButtonDisplay[];
const FILLED_DISPLAYS = ['default', ...INK_DISPLAYS] as const satisfies readonly RoundButtonDisplay[];
const QUIET_DISPLAYS = ['inverted', 'quietDestructive', 'plain'] as const satisfies readonly RoundButtonDisplay[];
const BARE_TEXT_DISPLAYS = ['inverted', 'quietDestructive'] as const satisfies readonly RoundButtonDisplay[];

function paintOf(theme: typeof lightTheme, display: RoundButtonDisplay, state: Readonly<{ hovered?: boolean; disabled?: boolean }> = {}) {
    return resolveRoundButtonPaint(theme, { display, secondaryFill: fixedThemePaint(theme.colors.edge.fill), ...state });
}

describe('RoundButton hover paint', () => {
    for (const [name, theme] of [['light', lightTheme], ['dark', darkTheme]] as const) {
        it(`moves the primary's fill and lays a hover ink over every other filled display, ${name}`, () => {
            expect(paintOf(theme, 'default', { hovered: true }).background.color).not.toBe(paintOf(theme, 'default').background.color);
            for (const display of INK_DISPLAYS) {
                const rest = paintOf(theme, display);
                const hovered = paintOf(theme, display, { hovered: true });
                // The owner names the ink whenever the display takes one; the renderer shows it under the pointer only.
                expect(rest.hoverWash?.color, `${display} at rest`).toBe(theme.colors.surface.selected);
                // The fill stays; the wash is an authored translucent ink, which a material plane lets through.
                expect(hovered.background.color, `${display} fill`).toBe(rest.background.color);
                expect(hovered.hoverWash?.color, `${display} wash`).toBe(theme.colors.surface.selected);
                expect(Color(hovered.hoverWash!.color).alpha(), `${display} wash alpha`).toBeLessThan(1);
                expect(hovered.foreground.color, `${display} ink`).toBe(rest.foreground.color);
            }
        });

        it(`keeps the primary's gradient while hovered, one step toward its label ink, ${name}`, () => {
            const rest = paintOf(theme, 'default');
            const hovered = paintOf(theme, 'default', { hovered: true });
            expect(rest.gradient).toBeDefined();
            expect(hovered.gradient?.colors).toHaveLength(rest.gradient!.colors.length);
            expect(hovered.gradient?.colors).not.toEqual(rest.gradient!.colors);
            expect(hovered.gradient?.start).toEqual(rest.gradient!.start);
            expect(hovered.gradient?.end).toEqual(rest.gradient!.end);
        });

        it(`gives a disabled button no hover paint, ${name}`, () => {
            for (const display of FILLED_DISPLAYS) {
                expect(paintOf(theme, display, { hovered: true, disabled: true }), display).toEqual(paintOf(theme, display, { disabled: true }));
            }
        });

        it(`leaves a button without a fill alone, ${name}`, () => {
            for (const display of QUIET_DISPLAYS) {
                expect(paintOf(theme, display, { hovered: true }), display).toEqual(paintOf(theme, display));
            }
        });
    }
});

describe('RoundButton hover state', () => {
    type Screen = Awaited<ReturnType<typeof renderScreen>>;
    const pillOf = (screen: Screen, id: string) => flattenTestStyle(
        screen.findByTestId(id)!.findAll(node => node.props?.dataSet?.surface === 'button')[0]!.props.style,
    );
    const washOf = (screen: Screen, id: string) => screen.findByTestId(id)!.findAll(node => node.props?.pointerEvents === 'none'
        && flattenTestStyle(node.props.style).backgroundColor === lightTheme.colors.surface.selected).length;
    const hover = async (screen: Screen, id: string, over: boolean) => {
        await act(async () => {
            if (over) screen.findByTestId(id)!.props.onHoverIn?.({ nativeEvent: { pointerType: 'mouse' } });
            else screen.findByTestId(id)!.props.onHoverOut?.();
        });
    };

    it('paints each enabled filled display on hover and puts it back when the pointer leaves', async () => {
        const screen = await renderScreen(<>
            {FILLED_DISPLAYS.map(display => <RoundButton key={display} title="Publish" display={display} size="small" testID={`hover-${display}`} onPress={() => {}} />)}
        </>);
        for (const display of FILLED_DISPLAYS) {
            const id = `hover-${display}`;
            const rest = pillOf(screen, id).backgroundColor;
            expect(washOf(screen, id), `${display} at rest`).toBe(0);
            await hover(screen, id, true);
            // The primary moves its own fill; the others keep theirs and take the ink over it.
            if (display === 'default') expect(pillOf(screen, id).backgroundColor).not.toBe(rest);
            else expect(washOf(screen, id), `${display} hovered`).toBe(1);
            await hover(screen, id, false);
            expect(pillOf(screen, id).backgroundColor, `${display} left`).toBe(rest);
            expect(washOf(screen, id), `${display} left`).toBe(0);
        }
    });

    it('gives a disabled button no hover visual', async () => {
        const screen = await renderScreen(<>
            {FILLED_DISPLAYS.map(display => <RoundButton key={display} title="Publish" display={display} size="small" disabled testID={`off-${display}`} />)}
        </>);
        for (const display of FILLED_DISPLAYS) {
            const id = `off-${display}`;
            const rest = pillOf(screen, id).backgroundColor;
            await hover(screen, id, true);
            expect(pillOf(screen, id).backgroundColor, display).toBe(rest);
            expect(washOf(screen, id), display).toBe(0);
        }
    });

    it('underlines a bare text button\'s words under the pointer, like every text link', async () => {
        const screen = await renderScreen(<>
            {BARE_TEXT_DISPLAYS.map(display => <RoundButton key={display} title="Show archived" display={display} size="small" testID={`text-${display}`} onPress={() => {}} />)}
        </>);
        const labelOf = (id: string) => flattenTestStyle(screen.findByTestId(id)!.findAll(node => node.props?.dataSet?.surface === 'button' && node.props.dataSet.part === 'label')[0]!.props.style);
        for (const display of BARE_TEXT_DISPLAYS) {
            const id = `text-${display}`;
            expect(labelOf(id).textDecorationLine).toBeUndefined();
            await hover(screen, id, true);
            expect(labelOf(id).textDecorationLine, display).toBe('underline');
            await hover(screen, id, false);
            expect(labelOf(id).textDecorationLine).toBeUndefined();
        }
    });
});
