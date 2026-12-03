import { View } from 'react-native';

import { useOptionalHappierUiPalette } from '../../environment/context.js';
import type { HappierUiTheme } from '../../environment/types.js';
import type { HappierPortableStyle, HappierStyleProp } from '../portableTypes.js';

/** The mark's outer diameter, its ring and the chosen dot's inset (deploy-flow-final `.ch .rd`). */
export const HAPPIER_RADIO_MARK_METRICS = Object.freeze({
  size: 16,
  ringWidth: 1.5,
  /** The chosen dot's inset from the ring's inner edge. */
  dotInset: 3,
});

type RadioMarkInks = Readonly<{
  selected: boolean;
  /** The chosen ring and dot's colour (ink). */
  ink: string;
  /** The unchosen ring's colour. */
  quiet: string;
  /** The centre: the surface the mark stands on. */
  surface: string;
  disabled?: boolean;
}>;

/**
 * The ring's geometry and ink for owners that hold colours rather than a whole theme (a tile grid's own palette). The
 * chosen dot is {@link HappierRadioMarkShape}'s; every single-choice mark is that one drawing.
 */
export function resolveHappierRadioMarkStyle(input: RadioMarkInks): HappierPortableStyle {
  const { size, ringWidth } = HAPPIER_RADIO_MARK_METRICS;
  return {
    width: size,
    height: size,
    borderRadius: size / 2,
    borderWidth: ringWidth,
    borderColor: input.selected ? input.ink : input.quiet,
    backgroundColor: input.surface,
    opacity: input.disabled ? 0.4 : 1,
    flexShrink: 0,
  };
}

const DOT_STYLE: HappierPortableStyle = Object.freeze({
  position: 'absolute',
  top: HAPPIER_RADIO_MARK_METRICS.dotInset,
  left: HAPPIER_RADIO_MARK_METRICS.dotInset,
  right: HAPPIER_RADIO_MARK_METRICS.dotInset,
  bottom: HAPPIER_RADIO_MARK_METRICS.dotInset,
  borderRadius: HAPPIER_RADIO_MARK_METRICS.size / 2,
});

/** The one drawing: a thin quiet ring that turns ink with an ink dot inside when chosen. Decorative. */
export function HappierRadioMarkShape(props: RadioMarkInks & Readonly<{ testID?: string; style?: HappierStyleProp }>) {
  return (
    <View
      testID={props.testID}
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={[resolveHappierRadioMarkStyle(props), props.style]}
    >
      {props.selected ? <View testID={props.testID === undefined ? undefined : `${props.testID}:dot`} style={[DOT_STYLE, { backgroundColor: props.ink }]} /> : null}
    </View>
  );
}

/**
 * The one single-choice mark: a thin quiet ring that turns ink, with an ink dot, when chosen. It is decorative —
 * the row or option that carries it owns the `radio` role, the checked state and the keyboard — so it is hidden from
 * assistive technology. A Collection table's leading choice column, a Keep/region option list and an author's own
 * radio rows all draw this one mark. The quiet ring takes the host's radio ink.
 *
 * Choosing is a high-frequency, direct action, so the mark changes at once (no animation of its own).
 */
export function HappierRadioMark(
  props: Readonly<{
    selected: boolean;
    disabled?: boolean;
    theme: HappierUiTheme;
    testID?: string;
    style?: HappierStyleProp;
  }>,
) {
  const palette = useOptionalHappierUiPalette(props.theme);
  return (
    <HappierRadioMarkShape
      selected={props.selected}
      ink={props.theme.colors.text}
      quiet={palette?.radioInactive ?? props.theme.colors.mutedText}
      surface={props.theme.colors.surface}
      {...(props.disabled === undefined ? {} : { disabled: props.disabled })}
      {...(props.testID === undefined ? {} : { testID: props.testID })}
      {...(props.style === undefined ? {} : { style: props.style })}
    />
  );
}
