import {
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from 'react';
import { View } from 'react-native';

import { useOptionalHappierUiAccessibility } from '../../environment/context.js';
import type { HappierUiTheme } from '../../environment/types.js';
import { HappierPressable } from '../interaction/Pressable.js';
import { happierDiscretePressStyle } from '../interaction/pressFeedback.js';
import {
  HappierField,
  HappierTextField,
  HappierValidationMessage,
} from './Fields.js';
import {
  formatHappierLocalDateInput,
  formatHappierLocalTimeInput,
  parseHappierLocalDateTime,
  type HappierLocalDateTimeDraft,
} from './localDateTimeValue.js';

export type HappierLocalDateTimePickerMode = 'date' | 'time';

/** One open picker: which part, where it hangs, what it shows, and how it answers. */
export type HappierLocalDateTimePickerRequest = Readonly<{
  mode: HappierLocalDateTimePickerMode;
  /** The field the picker hangs from. */
  anchorRef: RefObject<unknown>;
  /** The typed moment or the part being picked, with now filling in an incomplete draft. */
  value: Date;
  /** The earliest day the picker offers, when the caller constrains it. */
  minimumDate?: Date;
  /** The picked moment; the field takes the part it asked for and keeps the other. */
  onChange: (value: Date) => void;
  onDismiss: () => void;
}>;

/**
 * The host's own platform date and time picker. Absent where the host has none (a binary without the
 * native picker, an isolated test), and then the field is typed alone.
 */
export type HappierLocalDateTimePickerHost = Readonly<{
  /** The glyph on each field's picker button (a calendar, a clock). */
  renderGlyph: (mode: HappierLocalDateTimePickerMode) => ReactNode;
  renderPicker: (request: HappierLocalDateTimePickerRequest) => ReactNode;
}>;

export type HappierLocalDateTimeFieldProps = Readonly<{
  /** When supplied, the reading must be after this instant; omitted for historical readings. */
  nowMs?: number;
  value: HappierLocalDateTimeDraft;
  onChange: (value: HappierLocalDateTimeDraft) => void;
  labels: Readonly<{ date: string; time: string; pastInstant: string }>;
  /**
   * `date`: only the day is asked (something that starts with a day, at an hour the caller states in words); the
   * draft's time stays the caller's. Default: the day and the time.
   */
  parts?: 'date';
  /** Use the calendar to edit the day when the host supplies one. */
  dateEntry?: 'picker';
  /** Distinguishes this field's controls from any other on the same screen. */
  testIDPrefix: string;
  disabled?: boolean;
  controlRef?: Parameters<typeof HappierTextField>[0]['controlRef'];
  picker?: HappierLocalDateTimePickerHost;
  theme: HappierUiTheme;
}>;

const TIME_FIELD_WIDTH = 132;
/** A whole `YYYY-MM-DD` beside the picker button; narrower, the time wraps below. */
const DATE_FIELD_MIN_WIDTH = 168;
const PICKER_BUTTON_WIDTH = 40;

/**
 * One local date and time, typed or picked: a date field and a time field, each with the host's picker
 * behind its own button, and one message when the reading violates a supplied future bound. It owns no domain
 * meaning; the caller decides what the instant is for (a reminder, a lease's end, an expiry), what the
 * fields are called, and what to do while the reading does not resolve
 * (`resolveHappierFutureLocalDateTime` returns `null`).
 */
export function HappierLocalDateTimeField(
  props: HappierLocalDateTimeFieldProps,
): ReactElement {
  const { theme, picker } = props;
  const reducedMotion =
    useOptionalHappierUiAccessibility()?.reducedMotion === true;
  const [pickerMode, setPickerMode] =
    useState<HappierLocalDateTimePickerMode | null>(null);
  const dateAnchorRef = useRef<View | null>(null);
  const timeAnchorRef = useRef<View | null>(null);
  const parsed = parseHappierLocalDateTime(props.value);
  const draftTime = pickerMode === 'time' ? props.value.time : '';
  const pickerValue = useMemo(() => {
    const fallback = new Date(parsed ?? props.nowMs ?? Date.now());
    if (parsed !== null || draftTime === '') return fallback;
    // Keep an incomplete draft's clock reading while the person chooses its minutes.
    const partial = parseHappierLocalDateTime({ date: formatHappierLocalDateInput(fallback), time: draftTime });
    return partial === null ? fallback : new Date(partial);
  }, [draftTime, parsed, props.nowMs]);

  const part = (mode: HappierLocalDateTimePickerMode) => {
    const label = props.labels[mode];
    const pickDate = mode === 'date' && props.dateEntry === 'picker' && picker !== undefined;
    return (
      <HappierField
        label={label}
        readOnly={pickDate}
        disabled={props.disabled}
        theme={theme}
        style={
          mode === 'date'
            ? { flexGrow: 1, flexShrink: 1, flexBasis: DATE_FIELD_MIN_WIDTH, minWidth: DATE_FIELD_MIN_WIDTH }
            : { width: TIME_FIELD_WIDTH }
        }
      >
        <View
          ref={mode === 'date' ? dateAnchorRef : timeAnchorRef}
          style={{ position: 'relative' }}
        >
          <HappierTextField
            label={label}
            controlRef={mode === 'date' && !pickDate ? props.controlRef : undefined}
            disabled={props.disabled}
            value={props.value[mode]}
            onChangeText={(text) =>
              props.onChange({ ...props.value, [mode]: text })
            }
            placeholder={mode === 'date' ? pickDate ? undefined : 'YYYY-MM-DD' : '09:00'}
            autoCapitalize="none"
            autoCorrect={false}
            {...(mode === 'time'
              ? { keyboardType: 'numbers-and-punctuation' as const }
              : {})}
            testID={`${props.testIDPrefix}-${mode}-input`}
            theme={theme}
          />
          {picker && !props.disabled ? (
            <HappierPressable
              testID={`${props.testIDPrefix}-${mode}-picker-button`}
              controlRef={pickDate ? props.controlRef : undefined}
              accessibilityRole="button"
              accessibilityLabel={label}
              expanded={pickerMode === mode}
              // The glyph button sits inside the field: its hit area never reaches left into the text it shares the field with.
              hitReach={{ left: 0 }}
              onPress={() =>
                setPickerMode((current) => (current === mode ? null : mode))
              }
              style={({ pressed }) => [
                {
                  position: 'absolute',
                  right: 4,
                  top: 4,
                  bottom: 4,
                  width: PICKER_BUTTON_WIDTH,
                  alignItems: 'center',
                  justifyContent: 'center',
                },
                happierDiscretePressStyle(pressed, reducedMotion),
              ]}
            >
              {picker.renderGlyph(mode)}
            </HappierPressable>
          ) : null}
        </View>
      </HappierField>
    );
  };

  return (
    <View style={{ gap: theme.spacing.medium }}>
      {/* A column too narrow for both fields puts the time under the date instead of clipping the date. */}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.medium }}>
        {part('date')}
        {props.parts === 'date' ? null : part('time')}
      </View>
      {picker && pickerMode && !props.disabled
        ? picker.renderPicker({
            mode: pickerMode,
            anchorRef: pickerMode === 'date' ? dateAnchorRef : timeAnchorRef,
            value: pickerValue,
            ...(props.nowMs === undefined ? {} : { minimumDate: new Date(props.nowMs) }),
            onDismiss: () => setPickerMode(null),
            onChange: (picked) =>
              props.onChange(
                pickerMode === 'date'
                  ? {
                      ...props.value,
                      date: formatHappierLocalDateInput(picked),
                    }
                  : {
                      ...props.value,
                      time: formatHappierLocalTimeInput(picked),
                    },
              ),
          })
        : null}
      {parsed !== null && props.nowMs !== undefined && parsed <= props.nowMs ? (
        <HappierValidationMessage
          message={props.labels.pastInstant}
          testID={`${props.testIDPrefix}-past-instant`}
          theme={theme}
        />
      ) : null}
    </View>
  );
}
