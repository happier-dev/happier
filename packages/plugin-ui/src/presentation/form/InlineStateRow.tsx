import type { ReactNode } from 'react';
import { View } from 'react-native';

import { useOptionalHappierUiTypography } from '../../environment/context.js';
import { HAPPIER_SPACE_STEPS } from '../../environment/spacing.js';
import type { HappierUiTheme } from '../../environment/types.js';
import { HappierPressable } from '../interaction/Pressable.js';
import { HappierTextLinkButton } from '../interaction/TextLinkButton.js';
import { HAPPIER_SMALL_BUTTON_HEIGHT, resolveHappierButtonChrome, useHappierButtonMaterial } from '../interaction/buttonChrome.js';
import { HAPPIER_TYPE_SCALE } from '../text/typeScale.js';
import { resolveHappierTypeRoleStyle } from '../text/typeRole.js';
import { HappierText } from '../text/Text.js';
import { HAPPIER_DECISION_BLOCK_METRICS } from './DecisionBlock.js';

export type HappierInlineStateRowAction = Readonly<{
  label: string;
  onPress: () => unknown;
  disabled?: boolean;
}>;

export type HappierInlineStateRowProps = Readonly<{
  title: string;
  subtitle: string;
  theme: HappierUiTheme;
  /** Omit when the containing choice already identifies the service. */
  leading?: ReactNode;
  action?: HappierInlineStateRowAction & Readonly<{ variant?: 'primary' | 'secondary' }>;
  /** A quiet second operation, continuing the subtitle sentence. */
  linkAction?: HappierInlineStateRowAction;
  testID?: string;
}>;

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
  return (
    <View testID={props.testID} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: HAPPIER_SPACE_STEPS.s12 }}>
      {props.leading ?? null}
      <View style={{ flex: 1, minWidth: 0 }}>
        <HappierText testID={id('title')} style={{ ...titleStyle, color: props.theme.colors.text }}>{props.title}</HappierText>
        <View testID={id('subtitle')} style={{ marginTop: HAPPIER_DECISION_BLOCK_METRICS.leadGapPx }}>
          {props.linkAction ? (
            <HappierTextLinkButton {...props.linkAction} testID={id('link')} Text={HappierText}
              note={{ text: props.subtitle, style: { ...subtitleStyle, color: props.theme.colors.secondaryText } }}
              labelStyle={{ ...subtitleStyle, lineHeight: subtitleHeight, color: props.theme.colors.text }}
              hoverColor={props.theme.colors.text} focusColor={props.theme.colors.focus} />
          ) : <HappierText style={{ ...subtitleStyle, color: props.theme.colors.secondaryText }}>{props.subtitle}</HappierText>}
        </View>
      </View>
      {props.action ? (
        <View style={{ flexShrink: 0, marginTop: (titleHeight - HAPPIER_SMALL_BUTTON_HEIGHT) / 2 }}>
          <HappierPressable testID={id('action')} accessibilityRole="button" accessibilityLabel={props.action.label}
            disabled={props.action.disabled} onPress={props.action.onPress}
            style={(state) => resolveHappierButtonChrome({ theme: props.theme, variant: props.action?.variant ?? 'secondary',
              size: 'small', disabled: state.disabled, focused: state.focused, pressed: state.pressed, ...material }).style}>
            <HappierText style={{ ...titleStyle, color: props.action.variant === 'primary' ? props.theme.colors.onAccent : props.theme.colors.text }}>{props.action.label}</HappierText>
          </HappierPressable>
        </View>
      ) : null}
    </View>
  );
}
