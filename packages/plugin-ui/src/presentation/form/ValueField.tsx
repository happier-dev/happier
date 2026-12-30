import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Platform, StyleSheet, Text, TextInput, View, type GestureResponderEvent } from 'react-native';

import { HAPPIER_RADIUS_V1 } from '../../environment/radius.js';
import { HAPPIER_TEXT_INPUT_FOCUS_RESET_STYLE, HAPPIER_TEXT_INPUT_WEB_MARKER } from '../interaction/focusVisible.js';
import type { HappierPortableStyle, HappierStyleProp } from '../portableTypes.js';
import { resolveHappierTypeScale } from '../text/typeScale.js';
import { HAPPIER_FIELD_BOX_METRICS } from './FieldBox.js';
import { useHappierFieldValueDraft } from './fieldValueDraft.js';

/** A press on the lead that moves less than this is still a press, not a pull at the number. */
const PULL_START_PX = 3;
/** How far the finger travels for one step of the value. */
const PULL_STEP_PX = 4;

export type HappierValueFieldColors = Readonly<{
  text: string;
  lead: string;
  fill: string;
  focusFill: string;
  focusRing: string;
}>;

/** What a number may be, and how far one arrow press or one pull step moves it. Shift moves ten steps. */
export type HappierValueFieldNumber = Readonly<{ min?: number; max?: number; step?: number; unit?: string }>;

export type HappierValueFieldProps = Readonly<{
  /** A word, an icon or a swatch in front of the value. With `number` it is also what a person pulls at. */
  lead?: ReactNode;
  /** The field's name for assistive technology; its lead may only be a glyph. */
  label: string;
  value: string;
  /** The value to keep: once on Enter, blur, an arrow press, or at the end of a pull. Absent: the field only reads. */
  onCommit?: (value: string) => void;
  /** Each value a pull passes on its way. The end of it arrives as one commit. */
  onPreview?: (value: string) => void;
  number?: HappierValueFieldNumber;
  align?: 'start' | 'end';
  heightPx?: number;
  colors: HappierValueFieldColors;
  /** The host's text face for the lead and the value. */
  face?: string;
  trailing?: ReactNode;
  placeholder?: string;
  /** `data-*` facts on the input (a readout that a drag on a canvas writes to). */
  inputDataSet?: Readonly<Record<string, string>>;
  style?: HappierStyleProp;
  testID?: string;
}>;

function readNumber(text: string): { value: number; unit: string } | null {
  const match = /^\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*([a-z]+|%)?\s*$/iu.exec(text);
  const value = Number(match?.[1]);
  return Number.isFinite(value) ? { value, unit: match?.[2] ?? '' } : null;
}

/** A typed number outside its bounds is the nearest one it may be, in its own unit; any other text stays as typed. */
function withinBounds(text: string, number: HappierValueFieldNumber | undefined): string {
  const typed = number ? readNumber(text) : null;
  if (!number || !typed) return text;
  const kept = Math.min(number.max ?? Infinity, Math.max(number.min ?? -Infinity, typed.value));
  return kept === typed.value ? text : `${kept}${typed.unit}`;
}

/** The value `steps` away, inside its bounds and in its own unit, or null when the text is not one number. */
export function stepHappierValue(text: string, steps: number, number: HappierValueFieldNumber): string | null {
  const current = readNumber(text);
  if (!current) return null;
  const step = number.step ?? 1;
  const digits = Math.max(0, (String(step).split('.')[1] ?? '').length, (String(current.value).split('.')[1] ?? '').length);
  const stepped = Number((current.value + steps * step).toFixed(digits));
  const next = Math.min(number.max ?? Infinity, Math.max(number.min ?? -Infinity, stepped));
  return next === current.value ? text : `${next}${current.unit}`;
}

/**
 * One value of a part, in an inspector: the compact filled box Design's Inspector and the Browser's page editor share.
 * The draft belongs to the shared field-draft owner, so a value is written once and never per keystroke.
 */
export function HappierValueField(props: HappierValueFieldProps) {
  const { colors, number, onCommit, onPreview } = props;
  const [focused, setFocused] = useState(false);
  const input = useRef<TextInput>(null);
  const editable = onCommit !== undefined;
  const draft = useHappierFieldValueDraft({
    value: props.value,
    committedValue: props.value,
    onCommit: (next) => { onCommit?.(next); },
    normalize: (text) => withinBounds(text, number),
  });
  // RNW TextInput does not forward the DOM title. Keep truncated values readable on hover.
  useLayoutEffect(() => {
    if (Platform.OS === 'web' && input.current instanceof HTMLInputElement) input.current.title = draft.draft;
  }, [draft.draft]);
  const pull = useRef<Readonly<{ x: number; from: string; last: string; moved: boolean }> | null>(null);
  const pullable = editable && number !== undefined && readNumber(draft.draft) !== null;

  const cancelPull = () => {
    const start = pull.current;
    pull.current = null;
    if (start?.moved) onPreview?.(start.from);
  };
  const move = (event: GestureResponderEvent) => {
    const start = pull.current;
    if (!start || !number) return;
    const distance = event.nativeEvent.pageX - start.x;
    if (!start.moved && Math.abs(distance) < PULL_START_PX) return;
    const next = stepHappierValue(start.from, Math.round(distance / PULL_STEP_PX), number);
    if (next === null) return;
    pull.current = { ...start, last: next, moved: true };
    if (next !== start.last) onPreview?.(next);
  };
  const release = () => {
    const end = pull.current;
    pull.current = null;
    if (!end) return;
    if (!end.moved) { input.current?.focus(); return; }
    if (end.last !== end.from) draft.commitValue(end.last);
  };

  const heightPx = props.heightPx ?? HAPPIER_FIELD_BOX_METRICS.chipHeightPx;
  // A field drawn for a finger is also typed into without the browser zooming the page.
  const type = resolveHappierTypeScale(heightPx > HAPPIER_FIELD_BOX_METRICS.minHeightPx ? 'reading' : 'body', Platform.OS);
  const leadType = resolveHappierTypeScale('meta', Platform.OS);
  const face = props.face === undefined ? null : { fontFamily: props.face };
  const lead = typeof props.lead === 'string'
    ? <Text style={[{ color: colors.lead, fontSize: leadType.fontSize, lineHeight: leadType.lineHeight }, face]}>{props.lead}</Text>
    : props.lead;
  const pullStyle = pullable && Platform.OS === 'web' ? PULL_CURSOR : null;
  return (
    <View testID={props.testID} style={[
      styles.box,
      { minHeight: heightPx, backgroundColor: focused ? colors.focusFill : colors.fill },
      // A ring inside the box: the field keeps its size, and the row around it never moves.
      focused ? { boxShadow: `inset 0 0 0 1.5px ${colors.focusRing}` } : null,
      props.style,
    ]}>
      {lead ? (
        <View
          style={[styles.lead, pullStyle]}
          {...(pullable ? {
            onStartShouldSetResponder: () => true,
            onMoveShouldSetResponder: () => true,
            onResponderGrant: (event: GestureResponderEvent) => {
              pull.current = { x: event.nativeEvent.pageX, from: draft.draft, last: draft.draft, moved: false };
            },
            onResponderMove: move,
            onResponderRelease: release,
            onResponderTerminate: cancelPull,
          } : {})}
        >
          {lead}
        </View>
      ) : null}
      <TextInput
        ref={input}
        {...{ dataSet: { ...HAPPIER_TEXT_INPUT_WEB_MARKER.dataSet, ...props.inputDataSet } }}
        value={draft.draft}
        accessibilityLabel={props.label}
        editable={editable}
        placeholder={props.placeholder}
        placeholderTextColor={colors.lead}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        selectTextOnFocus={pullable}
        onChangeText={draft.change}
        onFocus={() => setFocused(true)}
        onBlur={() => { setFocused(false); draft.commit(); }}
        onSubmitEditing={draft.commit}
        onKeyPress={(event) => {
          const key = event.nativeEvent.key;
          if (key === 'Escape') { cancelPull(); draft.cancel(); return; }
          if (!editable || !number || (key !== 'ArrowUp' && key !== 'ArrowDown')) return;
          const shift = (event.nativeEvent as unknown as { shiftKey?: boolean }).shiftKey === true;
          const next = stepHappierValue(draft.draft, (key === 'ArrowUp' ? 1 : -1) * (shift ? 10 : 1), number);
          if (next === null) return;
          (event as unknown as { preventDefault?: () => void }).preventDefault?.();
          if (next !== draft.draft) draft.commitValue(next);
        }}
        testID={props.testID ? `${props.testID}.input` : undefined}
        style={[
          styles.input,
          HAPPIER_TEXT_INPUT_FOCUS_RESET_STYLE,
          { color: colors.text, fontSize: type.fontSize },
          props.align && { textAlign: props.align === 'end' ? 'right' : 'left' },
          face,
        ]}
      />
      {props.trailing}
    </View>
  );
}

const PULL_CURSOR = { cursor: 'ew-resize', touchAction: 'none', userSelect: 'none' } as unknown as HappierPortableStyle;

const styles = StyleSheet.create({
  box: {
    flexDirection: 'row',
    alignItems: 'center',
    minWidth: 0,
    gap: HAPPIER_FIELD_BOX_METRICS.chipGapPx,
    paddingLeft: HAPPIER_FIELD_BOX_METRICS.chipPaddingLeftPx,
    paddingRight: HAPPIER_FIELD_BOX_METRICS.chipPaddingRightPx,
    borderRadius: HAPPIER_RADIUS_V1.md,
  },
  lead: { alignSelf: 'stretch', minWidth: 12, justifyContent: 'center', alignItems: 'center', flexShrink: 0 },
  input: { flex: 1, minWidth: 0, padding: 0, borderWidth: 0, backgroundColor: 'transparent', fontVariant: ['tabular-nums'] },
});
