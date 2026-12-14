import type { ReactElement, ReactNode } from 'react';
import { View, type ViewStyle } from 'react-native';

import {
  useOptionalHappierUiPalette,
  useOptionalHappierUiTypography,
} from '../environment/context.js';
import type { HappierPortableStyle } from '../presentation/portableTypes.js';
import { HAPPIER_RADIUS_V1 } from '../environment/radius.js';
import { HAPPIER_SPACE_STEPS } from '../environment/spacing.js';
import { HappierText } from '../presentation/text/Text.js';
import { resolveHappierTypeRoleStyle } from '../presentation/text/typeRole.js';
import { usePluginTheme, usePluginTranslation } from './PluginUiProvider.js';

export type ValueChangeProps = Readonly<{
  /** What changed (a column, a field); drawn before the values. */
  label?: string;
  /** The value before the change, drawn struck. Absent, the change sets a new value (a new row's field). */
  before?: string;
  after: string;
  /** Data and identifiers (a cell, a key, a timestamp) draw in the code face; prose values keep the body face. */
  identifier?: boolean;
  testID?: string;
}>;

/**
 * One value changing, inline: the old value struck in the removed ink, an arrow, the new value in the added ink
 * (lab dbEdit-review). A long value wraps to the full width instead of being cut, and the new value follows on the
 * next line. Read aloud as one sentence: "status changed from open to paid".
 */
export function ValueChange(props: ValueChangeProps): ReactElement {
  const theme = usePluginTheme();
  const palette = useOptionalHappierUiPalette(theme);
  const typography = useOptionalHappierUiTypography();
  const translate = usePluginTranslation();
  const face = resolveHappierTypeRoleStyle('meta', theme, typography);
  const removedInk =
    palette?.versionControlRemoved ??
    theme.statusText?.danger ??
    theme.colors.danger;
  const addedInk =
    palette?.versionControlAdded ??
    theme.statusText?.success ??
    theme.colors.success;
  const label = props.label ?? '';
  const spoken =
    props.before === undefined
      ? translate(
          'happier.plugin-ui.valueChange.set',
          '{label} set to {after}',
          { label, after: props.after },
        )
      : translate(
          'happier.plugin-ui.valueChange.changed',
          '{label} changed from {before} to {after}',
          {
            label,
            before: props.before,
            after: props.after,
          },
        );
  const variant = props.identifier ? 'code' : undefined;
  const value = (
    text: string,
    ink: string,
    fill: string | undefined,
    struck: boolean,
  ) => (
    <HappierText
      variant={variant}
      selectable
      style={[
        variant ? null : face,
        VALUE_STYLE,
        { color: ink },
        fill ? { backgroundColor: fill } : null,
        struck ? STRUCK_STYLE : null,
      ]}
    >
      {text}
    </HappierText>
  );
  return (
    <View
      testID={props.testID}
      accessible
      accessibilityLabel={spoken.trim()}
      style={ROW_STYLE}
    >
      {props.label ? (
        <HappierText
          variant={variant}
          tone="secondary"
          style={[variant ? null : face, LABEL_STYLE]}
        >
          {props.label}
        </HappierText>
      ) : null}
      {props.before !== undefined ? (
        <>
          {value(
            props.before,
            removedInk,
            palette?.versionControlRemovedFill,
            true,
          )}
          {/* The arrow leads the new value, so a wrapped new value starts its own line with it. */}
          <View style={NEXT_STYLE}>
            <HappierText tone="muted" style={face}>
              →
            </HappierText>
            {value(props.after, addedInk, palette?.versionControlAddedFill, false)}
          </View>
        </>
      ) : (
        value(props.after, addedInk, palette?.versionControlAddedFill, false)
      )}
    </View>
  );
}

const ROW_STYLE: ViewStyle = {
  flexDirection: 'row',
  flexWrap: 'wrap',
  alignItems: 'center',
  columnGap: HAPPIER_SPACE_STEPS.s6,
  rowGap: HAPPIER_SPACE_STEPS.s4,
  minWidth: 0,
};
const NEXT_STYLE: ViewStyle = {
  flexDirection: 'row',
  alignItems: 'center',
  columnGap: HAPPIER_SPACE_STEPS.s6,
  maxWidth: '100%',
  flexShrink: 1,
};
const LABEL_STYLE: HappierPortableStyle = { marginRight: HAPPIER_SPACE_STEPS.s6 };
const VALUE_STYLE: HappierPortableStyle = {
  maxWidth: '100%',
  flexShrink: 1,
  paddingHorizontal: HAPPIER_SPACE_STEPS.s4,
  borderRadius: HAPPIER_RADIUS_V1.sm,
};
const STRUCK_STYLE: HappierPortableStyle = { textDecorationLine: 'line-through' };

export type ValueChangeMarkProps = Readonly<{
  /** `edited`: a staged new value; `added`: a value of a staged new row; `removed`: a value of a row staged for removal. */
  change: 'edited' | 'added' | 'removed';
  children: ReactNode;
  testID?: string;
}>;

/**
 * A value staged in place (a grid cell edited before Review): the value on its change's soft tint, a bar on its
 * leading edge (lab dbEdit-staged). It fills its cell's width, so the column reads which values will change.
 */
export function ValueChangeMark(props: ValueChangeMarkProps): ReactElement {
  const theme = usePluginTheme();
  const palette = useOptionalHappierUiPalette(theme);
  const [fill, bar] = props.change === 'added'
    ? [palette?.versionControlAddedFill, palette?.versionControlAdded ?? theme.colors.success]
    : props.change === 'removed'
      ? [palette?.versionControlRemovedFill, palette?.versionControlRemoved ?? theme.colors.danger]
      : [palette?.choiceSelected ?? palette?.selection, theme.colors.accent];
  return (
    <View testID={props.testID} style={[MARK_STYLE, { borderLeftColor: bar }, fill ? { backgroundColor: fill } : null]}>
      {props.children}
    </View>
  );
}

const MARK_STYLE: ViewStyle = {
  alignSelf: 'stretch',
  minWidth: 0,
  borderLeftWidth: 2,
  borderRadius: HAPPIER_RADIUS_V1.sm,
  paddingLeft: HAPPIER_SPACE_STEPS.s4,
  paddingRight: HAPPIER_SPACE_STEPS.s4,
  paddingVertical: HAPPIER_SPACE_STEPS.s2,
};
