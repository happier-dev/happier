import React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';

import { flattenTestStyle, renderScreen } from '@/dev/testkit';
import { darkTheme, lightTheme } from '@/theme';
import { fixedThemePaint } from '@/theme/profiles/themePaint';

import { RoundButton } from './RoundButton';
import {
  resolveRoundButtonPaint,
  type RoundButtonDisplay,
} from './roundButtonPaint';

const FILLED_DISPLAYS = [
  'default',
  'secondary',
  'destructive',
  'ghost',
] as const satisfies readonly RoundButtonDisplay[];
const BARE_TEXT_DISPLAYS = [
  'inverted',
  'quietDestructive',
] as const satisfies readonly RoundButtonDisplay[];

function paintOf(
  theme: typeof lightTheme,
  display: RoundButtonDisplay,
  state: Readonly<{ hovered?: boolean; disabled?: boolean }> = {},
) {
  return resolveRoundButtonPaint(theme, {
    display,
    secondaryFill: fixedThemePaint(theme.colors.edge.fill),
    ...state,
  });
}

describe('RoundButton hover paint', () => {
  for (const [name, theme] of [
    ['light', lightTheme],
    ['dark', darkTheme],
  ] as const) {
    it(`moves every filled display off its resting fill under the pointer, ${name}`, () => {
      for (const display of FILLED_DISPLAYS) {
        const rest = paintOf(theme, display);
        const hovered = paintOf(theme, display, { hovered: true });
        expect(hovered.background.color, `${display} fill`).not.toBe(
          rest.background.color,
        );
        expect(hovered.foreground.color, `${display} ink`).toBe(
          rest.foreground.color,
        );
      }
    });

    it(`keeps the primary's gradient while hovered, one step toward its label ink, ${name}`, () => {
      const rest = paintOf(theme, 'default');
      const hovered = paintOf(theme, 'default', { hovered: true });
      expect(rest.gradient).toBeDefined();
      expect(hovered.gradient?.colors).toHaveLength(
        rest.gradient!.colors.length,
      );
      expect(hovered.gradient?.colors).not.toEqual(rest.gradient!.colors);
      expect(hovered.gradient?.start).toEqual(rest.gradient!.start);
      expect(hovered.gradient?.end).toEqual(rest.gradient!.end);
    });

    it(`gives a disabled button no hover paint, ${name}`, () => {
      for (const display of FILLED_DISPLAYS) {
        expect(
          paintOf(theme, display, { hovered: true, disabled: true }),
          display,
        ).toEqual(paintOf(theme, display, { disabled: true }));
      }
    });

    it(`leaves a bare text button's paint alone: it answers hover with its words, ${name}`, () => {
      for (const display of BARE_TEXT_DISPLAYS) {
        expect(paintOf(theme, display, { hovered: true }), display).toEqual(
          paintOf(theme, display),
        );
      }
    });
  }
});

describe('RoundButton hover state', () => {
  const pillOf = (
    screen: Awaited<ReturnType<typeof renderScreen>>,
    id: string,
  ) =>
    flattenTestStyle(
      screen
        .findByTestId(id)!
        .findAll((node) => node.props?.dataSet?.surface === 'button')[0]!.props
        .style,
    );
  const hover = async (
    screen: Awaited<ReturnType<typeof renderScreen>>,
    id: string,
    over: boolean,
  ) => {
    await act(async () => {
      if (over)
        screen
          .findByTestId(id)!
          .props.onHoverIn?.({ nativeEvent: { pointerType: 'mouse' } });
      else screen.findByTestId(id)!.props.onHoverOut?.();
    });
  };

  it('paints each enabled filled display on hover and puts it back when the pointer leaves', async () => {
    const screen = await renderScreen(
      <>
        {FILLED_DISPLAYS.map((display) => (
          <RoundButton
            key={display}
            title="Publish"
            display={display}
            size="small"
            testID={`hover-${display}`}
            onPress={() => {}}
          />
        ))}
      </>,
    );
    for (const display of FILLED_DISPLAYS) {
      const id = `hover-${display}`;
      const rest = pillOf(screen, id).backgroundColor;
      await hover(screen, id, true);
      expect(pillOf(screen, id).backgroundColor, `${display} hovered`).not.toBe(
        rest,
      );
      await hover(screen, id, false);
      expect(pillOf(screen, id).backgroundColor, `${display} left`).toBe(rest);
    }
  });

  it('gives a disabled button no hover visual', async () => {
    const screen = await renderScreen(
      <>
        {FILLED_DISPLAYS.map((display) => (
          <RoundButton
            key={display}
            title="Publish"
            display={display}
            size="small"
            disabled
            testID={`off-${display}`}
          />
        ))}
      </>,
    );
    for (const display of FILLED_DISPLAYS) {
      const id = `off-${display}`;
      const rest = pillOf(screen, id).backgroundColor;
      await hover(screen, id, true);
      expect(pillOf(screen, id).backgroundColor, display).toBe(rest);
    }
  });

  it("underlines a bare text button's words under the pointer, like every text link", async () => {
    const screen = await renderScreen(
      <>
        {BARE_TEXT_DISPLAYS.map((display) => (
          <RoundButton
            key={display}
            title="Show archived"
            display={display}
            size="small"
            testID={`text-${display}`}
            onPress={() => {}}
          />
        ))}
      </>,
    );
    const labelOf = (id: string) =>
      flattenTestStyle(
        screen
          .findByTestId(id)!
          .findAll(
            (node) =>
              node.props?.dataSet?.surface === 'button' &&
              node.props.dataSet.part === 'label',
          )[0]!.props.style,
      );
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
