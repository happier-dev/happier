import { createContext, useContext, useEffect, useId, useRef } from 'react';

import type { HappierUiTheme } from '../../environment/types.js';
import { HappierPressable } from '../interaction/Pressable.js';
import type { HappierStyleProp } from '../portableTypes.js';
import { HappierText } from '../text/Text.js';
import { useHappierDataTextStyles } from './dataText.js';

/**
 * The one control that opens a chart's exact values (Details, Exact values, Show all): quiet meta in the secondary
 * ink, like the axis it sits by, never a bold word under the plot. Every chart owner draws it here so it reads the
 * same under each plot; the owner decides only where it stands (the legend's end or its own trailing line).
 */
export type HappierDataValuesMenuEntry = Readonly<{
  /** What pressing does now ("Exact values" closed, "Hide values" open). */
  label: string;
  accessibilityLabel?: string;
  expanded: boolean;
  onPress: () => void;
  testID?: string;
}>;

/**
 * A host frame with a ⋯ menu (a widget card) takes every chart's values toggle (design clarity 1203 #29, review 82
 * #7): exact values are on-demand detail, so in a card they sit with the card's other on-demand entries instead of a
 * line or a word under each plot. The values still open in place under the chart, and the entry is one press away for
 * keyboard and screen readers. Each mounted toggle lends under its own key and withdraws when it goes. Without a host
 * frame (a plugin page, a specimen) the toggle stays under the chart, at the legend's end or on its own line.
 */
export const HappierDataValuesMenuContext = createContext<((key: string, entry: HappierDataValuesMenuEntry | null) => void) | null>(null);

export function HappierDataValuesToggle(props: Readonly<{
  theme: HappierUiTheme;
  /** The words shown now: what pressing does ("Details" closed, "Collapse" open). */
  label: string;
  accessibilityLabel?: string;
  expanded: boolean;
  onPress: () => void;
  style?: HappierStyleProp;
  testID?: string;
}>) {
  const lend = useContext(HappierDataValuesMenuContext);
  const key = useId();
  const lent = lend !== null;
  // The entry calls the latest press handler, so a re-created closure lends nothing new.
  const press = useRef(props.onPress);
  press.current = props.onPress;
  const accessibilityLabel = props.accessibilityLabel ?? props.label;
  useEffect(() => {
    if (!lent) return;
    lend(key, { label: props.label, accessibilityLabel, expanded: props.expanded, onPress: () => press.current(),
      ...(props.testID ? { testID: props.testID } : {}) });
  }, [lent, lend, key, props.label, accessibilityLabel, props.expanded, props.testID]);
  useEffect(() => lent ? () => lend(key, null) : undefined, [lent, lend, key]);
  // Lent to the frame's ⋯, the toggle draws nothing: its text styles are resolved only by the inline button.
  if (lent) return null;
  return <HappierDataValuesInlineToggle {...props} accessibilityLabel={accessibilityLabel} />;
}

function HappierDataValuesInlineToggle(props: Readonly<{
  theme: HappierUiTheme;
  label: string;
  accessibilityLabel: string;
  expanded: boolean;
  onPress: () => void;
  style?: HappierStyleProp;
  testID?: string;
}>) {
  const text = useHappierDataTextStyles(props.theme);
  return (
    // A button, so Space opens it as Enter does (review J-B52: the bare pressable answered Enter only).
    <HappierPressable testID={props.testID} accessibilityRole="button" accessibilityLabel={props.accessibilityLabel}
      expanded={props.expanded} onPress={props.onPress} style={props.style}>
      <HappierText style={{ ...text.caption, color: props.theme.colors.secondaryText }}>{props.label}</HappierText>
    </HappierPressable>
  );
}
