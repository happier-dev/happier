import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { resolveHappierUiPalette, useOptionalHappierUiPalette, useOptionalHappierUiTypography } from '../../environment/context.js';
import { HAPPIER_SPACE_STEPS } from '../../environment/spacing.js';
import type { HappierUiTheme } from '../../environment/types.js';
import { HappierPressable } from '../interaction/Pressable.js';
import { HappierTextLinkButton } from '../interaction/TextLinkButton.js';
import { HAPPIER_SMALL_BUTTON_HEIGHT, resolveHappierButtonChrome, useHappierButtonMaterial } from '../interaction/buttonChrome.js';
import { HAPPIER_TYPE_SCALE } from '../text/typeScale.js';
import { resolveHappierTypeRoleStyle } from '../text/typeRole.js';
import { HappierText } from '../text/Text.js';
import { HAPPIER_DECISION_BLOCK_METRICS } from './DecisionBlock.js';
import { HAPPIER_CHOICE_ROW_METRICS } from './RadioChoiceList.js';

export type HappierInlineStateRowAction = Readonly<{
  label: string;
  onPress: () => unknown;
  disabled?: boolean;
}>;

export type HappierInlineStateRowProps = Readonly<{
  title: string;
  /** Empty when the title says it all: the row then has no second line. */
  subtitle: string;
  theme: HappierUiTheme;
  /** Omit when the containing choice already identifies the service. */
  leading?: ReactNode;
  /**
   * `nested` (default): inside a choice's detail, on the parent's text edge; the action sits on the title line.
   * `list`: a first-level row of a list (deploy-flow-final f-b4): a 20 px mark 8 px before the text, and the mark,
   * text and action centred on one axis across the whole row.
   * `card`: a field's whole state on its own (machine-pick-1204 o-2none "Connect Vercel"): the row in the choice list's
   * own box (its hairline, corner and insets), the mark in a choice row's 16 px column, centred on one axis.
   */
  placement?: 'nested' | 'list' | 'card';
  action?: HappierInlineStateRowAction & Readonly<{ variant?: 'primary' | 'secondary' }>;
  /** A quiet second operation, continuing the subtitle sentence. */
  linkAction?: HappierInlineStateRowAction;
  testID?: string;
}>;

/** A first-level row's mark (f-b4): a 20 px box, 8 px before the text; the action stays 12 px after it. */
export const HAPPIER_INLINE_STATE_ROW_METRICS = Object.freeze({
  listMarkPx: 20,
  listMarkGapPx: HAPPIER_SPACE_STEPS.s8,
});

const CARD_MARK_STYLE = Object.freeze({
  width: HAPPIER_CHOICE_ROW_METRICS.leadingMarkPx,
  height: HAPPIER_CHOICE_ROW_METRICS.leadingMarkPx,
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
  marginRight: HAPPIER_CHOICE_ROW_METRICS.columnGapPx,
} as const);

const LIST_MARK_STYLE = Object.freeze({
  width: HAPPIER_INLINE_STATE_ROW_METRICS.listMarkPx,
  height: HAPPIER_INLINE_STATE_ROW_METRICS.listMarkPx,
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
  marginRight: HAPPIER_INLINE_STATE_ROW_METRICS.listMarkGapPx,
} as const);

/**
 * One flow prerequisite or empty row. The parent owns its border and insets: in a choice's
 * detail this starts exactly on the parent's text edge; in a list it uses the list's inset.
 */
export function HappierInlineStateRow(props: HappierInlineStateRowProps) {
  const typography = useOptionalHappierUiTypography();
  const material = useHappierButtonMaterial(props.theme);
  const titleStyle = resolveHappierTypeRoleStyle('label', props.theme, typography);
  const subtitleStyle = resolveHappierTypeRoleStyle('meta', props.theme, typography);
  const titleHeight = titleStyle.lineHeight ?? HAPPIER_TYPE_SCALE.label.lineHeight;
  const subtitleHeight = subtitleStyle.lineHeight ?? HAPPIER_TYPE_SCALE.meta.lineHeight;
  const id = (part: string) => props.testID === undefined ? undefined : `${props.testID}:${part}`;
  const card = props.placement === 'card';
  const list = props.placement === 'list' || card;
  const palette = useOptionalHappierUiPalette(props.theme) ?? resolveHappierUiPalette(props.theme);
  const mark = props.leading === undefined || props.leading === null ? null : list ? (
    <View testID={id('leading')} style={card ? CARD_MARK_STYLE : LIST_MARK_STYLE} aria-hidden importantForAccessibility="no-hide-descendants">{props.leading}</View>
  ) : props.leading;
  const words = (
    <View style={list ? { flexGrow: 1, flexShrink: 1, minWidth: 0 } : { flex: 1, minWidth: 0 }}>
      <HappierText testID={id('title')} style={{ ...titleStyle, color: props.theme.colors.text }}>{props.title}</HappierText>
      {props.subtitle === '' && !props.linkAction ? null : (
        <View testID={id('subtitle')} style={{ marginTop: HAPPIER_DECISION_BLOCK_METRICS.leadGapPx }}>
          {props.linkAction ? (
            <HappierTextLinkButton {...props.linkAction} testID={id('link')} Text={HappierText}
              note={{ text: props.subtitle, style: { ...subtitleStyle, color: props.theme.colors.secondaryText } }}
              labelStyle={{ ...subtitleStyle, lineHeight: subtitleHeight, color: props.theme.colors.text }}
              hoverColor={props.theme.colors.text} focusColor={props.theme.colors.focus} />
          ) : <HappierText style={{ ...subtitleStyle, color: props.theme.colors.secondaryText }}>{props.subtitle}</HappierText>}
        </View>
      )}
    </View>
  );
  const action = props.action ? (
    <View style={{ flexShrink: 0, ...(list ? null : { marginTop: (titleHeight - HAPPIER_SMALL_BUTTON_HEIGHT) / 2 }) }}>
      <HappierPressable testID={id('action')} accessibilityRole="button" accessibilityLabel={props.action.label}
        disabled={props.action.disabled} onPress={props.action.onPress}
        style={(state) => resolveHappierButtonChrome({ theme: props.theme, variant: props.action?.variant ?? 'secondary',
          size: 'small', disabled: state.disabled, focused: state.focused, pressed: state.pressed, ...material }).style}>
        <HappierText style={{ ...titleStyle, color: props.action.variant === 'primary' ? props.theme.colors.onAccent : props.theme.colors.text }}>{props.action.label}</HappierText>
      </HappierPressable>
    </View>
  ) : null;
  return (
    <View testID={props.testID} style={{ flexDirection: 'row', alignItems: list ? 'center' : 'flex-start', columnGap: list ? 0 : HAPPIER_SPACE_STEPS.s12,
      ...(card ? { borderWidth: StyleSheet.hairlineWidth, borderColor: palette.sheetBorder, borderRadius: HAPPIER_CHOICE_ROW_METRICS.radiusPx,
        paddingVertical: HAPPIER_CHOICE_ROW_METRICS.paddingVerticalPx, paddingHorizontal: HAPPIER_CHOICE_ROW_METRICS.paddingHorizontalPx } : null) }}>
      {list ? (
        <>
          {mark}
          {/* The sentence and the action are one wrapping row beside the mark: the action stands beside its sentence
              while both fit and under it, on the sentence's own edge, when the sentence needs the row, so a Machine
              name is never broken to make room for the button. */}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', flexGrow: 1, flexShrink: 1, minWidth: 0,
            columnGap: HAPPIER_SPACE_STEPS.s12, rowGap: HAPPIER_SPACE_STEPS.s8 }}>
            {words}
            {action}
          </View>
        </>
      ) : (
        <>
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', flex: 1, minWidth: 0, columnGap: HAPPIER_SPACE_STEPS.s12 }}>
            {mark}
            {words}
          </View>
          {action}
        </>
      )}
    </View>
  );
}
