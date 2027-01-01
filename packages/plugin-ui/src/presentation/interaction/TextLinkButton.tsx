import type { ComponentType, ReactNode } from 'react';
import { Platform, View } from 'react-native';

import type { HappierFocusable, HappierPortableStyle } from '../portableTypes.js';
import { happierFocusRingStyle } from './focusVisible.js';
import { HappierPressable } from './Pressable.js';
import { HAPPIER_PRESS_FEEDBACK_V1 } from './pressFeedback.js';
import { HAPPIER_SPACE_STEPS } from '../../environment/spacing.js';
import { HappierText } from '../text/Text.js';

export type HappierTextLinkButtonProps = Readonly<{
  label: string;
  /**
   * An `inline` link keeps its line's ink and stays underlined at rest. A `prose` link is that link among the words of
   * one text, and breaks across lines with them.
   */
  presentation?: 'standalone' | 'inline' | 'prose';
  onPress: () => unknown;
  accessibilityLabel?: string;
  expanded?: boolean;
  disabled?: boolean;
  testID?: string;
  nativeID?: string;
  Text: ComponentType<Readonly<{
    children: ReactNode;
    style: HappierPortableStyle;
    numberOfLines?: number;
    testID?: string;
  }>>;
  labelStyle: HappierPortableStyle & Readonly<{ lineHeight: number }>;
  hoverColor: string;
  focusColor: string;
  /** A sentence that wraps naturally, with the action following its final separator. */
  note?: Readonly<{ text: string; style: HappierPortableStyle }>;
  /** The host's hit-area request; a finger's touch target applies without it. It never widens the label. */
  minimumTargetSize?: number;
  /** The free space above and below the line the hit area may take (the container's padding, half the gap to a neighbour). Omitted, it reaches the whole target. */
  verticalReach?: number;
  /** A surface's way to land keyboard focus on this link. */
  controlRef?: (instance: HappierFocusable | null) => void;
  /** The host's glyph before the words, in their ink (a quiet link on its own line: "Compare plans"). */
  leading?: ReactNode;
  /** A destination's leaving-the-app glyph, after its words. */
  trailing?: ReactNode;
}>;

/** One inline operation owner for host links and Find notes, with host-bound text and theme. */
export function HappierTextLinkButton(props: HappierTextLinkButtonProps): ReactNode {
  if (props.presentation === 'prose') return <ProseLink {...props} />;
  const action = (
    <HappierPressable
      testID={props.testID}
      nativeID={props.nativeID}
      controlRef={props.controlRef}
      accessibilityRole={props.presentation === 'inline' ? 'link' : 'button'}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      expanded={props.expanded}
      disabled={props.disabled}
      onPress={props.onPress}
      // The hit area reaches above and below the line and never sideways over the neighbouring words,
      // however short the label.
      hitTarget={props.minimumTargetSize}
      hitReach={{ left: 0, right: 0, ...(props.verticalReach === undefined ? null : { top: props.verticalReach, bottom: props.verticalReach }) }}
      style={(state) => ({
        alignSelf: 'flex-start',
        maxWidth: '100%',
        // A short action keeps its line; a long action wraps inside the host's available width.
        // The minimum also leaves room for text enlarged by the browser or OS.
        minHeight: props.labelStyle.lineHeight,
        opacity: state.disabled ? 0.4 : state.pressed ? HAPPIER_PRESS_FEEDBACK_V1.opacity : 1,
      })}
    >
      {(state) => (
        <View style={{
          borderRadius: 4,
          ...(props.leading || props.trailing ? { flexDirection: 'row' as const, alignItems: 'center' as const, gap: HAPPIER_SPACE_STEPS.s4,
            ...(props.leading ? { marginLeft: -3 } : null) } : null),
          ...happierFocusRingStyle({ visible: state.focused, color: props.focusColor }),
        }}>
          {props.leading}
          <props.Text style={{
            ...props.labelStyle,
            ...(props.presentation === 'inline' ? { textDecorationLine: 'underline' as const } : null),
            ...(state.hovered ? { ...(props.presentation === 'inline' ? null : { color: props.hoverColor }), textDecorationLine: 'underline' as const } : null),
          }}>
            {props.label}
          </props.Text>
          {props.trailing}
        </View>
      )}
    </HappierPressable>
  );
  return props.note ? <props.Text style={props.note.style}>{`${props.note.text} · `}{action}</props.Text> : action;
}

/** A glyph in a text stands on the baseline; this centres it on the words. */
const PROSE_GLYPH = { transform: [{ translateY: 2 }] } as const;

/** A box inside a text is one unbreakable block on every platform, so this link has none: it is text in the text. */
function ProseLink(props: HappierTextLinkButtonProps): ReactNode {
  const words = <>
    <props.Text style={{ ...props.labelStyle, textDecorationLine: 'underline' }}>{props.label}</props.Text>
    {props.trailing ? <>{'\u00a0'}<View style={PROSE_GLYPH}>{props.trailing}</View></> : null}
  </>;
  if (Platform.OS !== 'web') return (
    <HappierText testID={props.testID} nativeID={props.nativeID} accessibilityRole="link"
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      {...(props.disabled ? { style: { opacity: 0.4 } } : { onPress: () => { void props.onPress(); } })}>{words}</HappierText>
  );
  return (
    <HappierPressable
      testID={props.testID}
      nativeID={props.nativeID}
      controlRef={props.controlRef}
      accessibilityRole="link"
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      expanded={props.expanded}
      disabled={props.disabled}
      onPress={props.onPress}
      // Its neighbours are the sentence's own lines, so the hit area stays on the words.
      hitReach={{ left: 0, right: 0, top: 0, bottom: 0 }}
      style={(state) => ({
        // The web's own value: React Native's style type doesn't know it, React Native Web lays it out.
        display: 'inline' as never,
        borderRadius: 4,
        opacity: state.disabled ? 0.4 : state.pressed ? HAPPIER_PRESS_FEEDBACK_V1.opacity : 1,
        ...happierFocusRingStyle({ visible: state.focused, color: props.focusColor }),
      })}
    >
      {words}
    </HappierPressable>
  );
}
