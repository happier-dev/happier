import { Fragment, useId, useRef, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { resolveHappierUiPalette, useOptionalHappierUiPalette, useOptionalHappierUiTypography } from '../../environment/context.js';
import { HAPPIER_RADIUS_V1 } from '../../environment/radius.js';
import { HAPPIER_SPACE_STEPS } from '../../environment/spacing.js';
import type { HappierUiTheme } from '../../environment/types.js';
import { HappierPressable } from '../interaction/Pressable.js';
import { HappierSkeletonBlock } from '../feedback/Skeleton.js';
import { HAPPIER_PAGE_TEXT, resolveHappierPageTextStyle } from '../layout/pageText.js';
import { HappierText } from '../text/Text.js';
import { resolveHappierTypeRoleStyle } from '../text/typeRole.js';
import { HAPPIER_RADIO_MARK_METRICS, HappierRadioMark } from './RadioMark.js';

/** The gap between the mark and its label, and each option's vertical inset (lab `.fm-rd` rows). */
export const HAPPIER_RADIO_CHOICE_LIST_METRICS = Object.freeze({
  markGap: 10,
  optionPaddingVertical: 5,
});

/** A choice row's geometry (`presentation="rows"`, coherence lab r3e `.ch`): its insets and the gaps inside it. */
export const HAPPIER_CHOICE_ROW_METRICS = Object.freeze({
  paddingVerticalPx: HAPPIER_SPACE_STEPS.s12,
  /** A list whose rows are one line each (no option has a description; lab `.choices.one5`). */
  singleLinePaddingVerticalPx: HAPPIER_SPACE_STEPS.s10,
  /** The list's corner: the radius base (lab `.choices`, `--product-border-radius-lg`). */
  radiusPx: HAPPIER_RADIUS_V1.lg,
  paddingHorizontalPx: HAPPIER_SPACE_STEPS.s14,
  /** Between the radio mark, the text column and the trailing fact. */
  columnGapPx: HAPPIER_SPACE_STEPS.s12,
  /** Between the leading mark, the title and its tag on the title line. */
  titleGapPx: HAPPIER_SPACE_STEPS.s8,
  /** From the title line to the description. */
  descriptionGapPx: HAPPIER_SPACE_STEPS.s2,
  /** The leading mark's box: a brand or glyph at the radio's size. */
  leadingMarkPx: 16,
});

/** How far an unavailable choice row recedes (lab `.ch.dis`). */
const CHOICE_ROW_DISABLED_OPACITY = 0.55;

export type HappierRadioChoiceOption<T extends string = string> = Readonly<{
  id: T;
  title: string;
  /**
   * What choosing it means, one short line under the title (a level's consequence). With descriptions
   * each option reads as a row: title at the row-title step, its meaning in secondary ink beneath, the
   * mark level with the title's first line. The title stays the accessible name; the description follows it.
   */
  description?: string;
  disabled?: boolean;
  /** This option's own test id; otherwise `testIDPrefix:id`. */
  testID?: string;
  /**
   * What the option holds once chosen (a level's breakdown), shown on the option's text column under it.
   * A caller passes it for the chosen option only; it is not part of the option's accessible name.
   */
  detail?: ReactNode;
  /** Rows only: a mark before the title (a provider's brand, a target's glyph). */
  leading?: ReactNode;
  /** Rows only: a short qualifier after the title ("Last used", "Recommended", "Active"). */
  tag?: string;
  /** Rows only: one fact at the row's end, tabular (a price, a state). */
  trailing?: string;
  /**
   * Rows only: the trailing fact's tone; `warning` reads it in the warning status ink ("Signed out"). `quiet` is a
   * state word rather than a price ("Ready", "Needs setup"): the meta step in muted ink, on the title's line, and
   * announced with the row, so a long title keeps its width instead of sharing it with a tag.
   */
  trailingTone?: 'warning' | 'quiet';
  /** Rows only: the trailing fact's quiet unit ("/mo"), the price-line style. */
  trailingUnit?: string;
}>;

export type HappierRadioChoiceListProps<T extends string> = Readonly<{
    options: readonly HappierRadioChoiceOption<T>[];
    value: T | null;
    onChange: (id: T) => void;
    accessibilityLabel: string;
    disabled?: boolean;
    theme: HappierUiTheme;
    /** Each option's test id is `prefix:id`. */
    testIDPrefix?: string;
    /** A host binds its own text owner; the default is the row-description step in primary ink. */
    renderTitle?: (option: HappierRadioChoiceOption<T>, selected: boolean) => ReactNode;
    /**
     * `compact` (default): radio rows inside a summary or a settings section. `rows`: a flow's choice rows — one
     * bordered list with a hairline between rows, each row its mark, title, tag, description and trailing fact; the
     * chosen row is filled edge to edge with the lightest selection and opens its `detail` inside it.
     */
    presentation?: 'compact' | 'rows';
    /**
     * Rows presentation only: reserves `count` placeholder rows inside the same bordered sheet and row geometry
     * while `options` is still loading, so arriving rows replace them without shifting content below.
     */
    loadingRows?: Readonly<{ count: number; leading?: boolean; testID?: string }>;
  }>;

/**
 * One choice among a few long-labelled options, as a compact list of radio rows: the control for a
 * decision whose options are sentences ("Stop after 1 h unused") and so do not fit a segmented bar,
 * inside a summary, a settings section or a provisioner's options page. State the chosen option's
 * consequence in one line beneath it; the list itself draws only the options.
 *
 * It is a real radio group: one tab stop on the chosen option, arrow keys move and choose (a radio
 * group has no separate focus and selection), and each option announces its checked state. The mark
 * is the shared `HappierRadioMark`.
 */
export function HappierRadioChoiceList<T extends string>(props: HappierRadioChoiceListProps<T>) {
  return props.presentation === 'rows' ? <HappierChoiceRows {...props} /> : <HappierCompactRadioChoices {...props} />;
}

function HappierCompactRadioChoices<T extends string>(props: HappierRadioChoiceListProps<T>) {
  const typography = useOptionalHappierUiTypography();
  const descriptionIdBase = useId();
  const { controls, tabStop, onKeyDown } = useRadioGroupKeys(props);
  const titleText = resolveHappierPageTextStyle('rowTitle', typography);
  const descriptionText = resolveHappierPageTextStyle('rowDescription', typography);
  // The mark centres on the title's first line, not on the whole title-and-description block.
  const describedMarkOffset = Math.max(0, (HAPPIER_PAGE_TEXT.rowTitle.lineHeight - HAPPIER_RADIO_MARK_METRICS.size) / 2);
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={props.accessibilityLabel}
      aria-label={props.accessibilityLabel}
    >
      {props.options.map((option, index) => {
        const selected = option.id === props.value;
        const disabled = props.disabled === true || option.disabled === true;
        const described = option.description !== undefined && option.description.length > 0;
        const descriptionId = `${descriptionIdBase}-${option.id}-description`;
        return (
          <Fragment key={option.id}>
          <HappierPressable
            testID={option.testID ?? (props.testIDPrefix ? `${props.testIDPrefix}:${option.id}` : undefined)}
            controlRef={(instance) => {
              controls.current[index] = instance;
            }}
            accessibilityRole="radio"
            accessibilityLabel={option.title}
            {...(described ? { accessibilityHint: option.description, describedById: descriptionId } : {})}
            checked={selected}
            tabIndex={option.id === tabStop ? 0 : -1}
            disabled={disabled}
            onPress={() => props.onChange(option.id)}
            onKeyDown={onKeyDown(index)}
            style={{
              flexDirection: 'row',
              alignItems: described ? 'flex-start' : 'center',
              gap: HAPPIER_RADIO_CHOICE_LIST_METRICS.markGap,
              paddingVertical: HAPPIER_RADIO_CHOICE_LIST_METRICS.optionPaddingVertical,
            }}
          >
            <HappierRadioMark
              selected={selected}
              disabled={disabled}
              theme={props.theme}
              {...(described ? { style: { marginTop: describedMarkOffset } } : {})}
            />
            {described ? (
              <View style={{ flexShrink: 1, flexGrow: 1 }}>
                <HappierText style={{ ...titleText, color: props.theme.colors.text }}>{option.title}</HappierText>
                <HappierText nativeID={descriptionId} style={{ ...descriptionText, color: props.theme.colors.secondaryText }}>
                  {option.description}
                </HappierText>
              </View>
            ) : props.renderTitle ? (
              props.renderTitle(option, selected)
            ) : (
              <HappierText
                style={{
                  ...resolveHappierPageTextStyle('rowDescription', typography),
                  color: props.theme.colors.text,
                  flexShrink: 1,
                }}
              >
                {option.title}
              </HappierText>
            )}
          </HappierPressable>
          {option.detail === undefined || option.detail === null ? null : (
            <View style={{ paddingLeft: HAPPIER_RADIO_MARK_METRICS.size + HAPPIER_RADIO_CHOICE_LIST_METRICS.markGap, paddingBottom: HAPPIER_RADIO_CHOICE_LIST_METRICS.optionPaddingVertical }}>
              {option.detail}
            </View>
          )}
          </Fragment>
        );
      })}
    </View>
  );
}

/** The keyboard model both presentations share: arrows move and choose, skipping unavailable options, around the ends. */
function useRadioGroupKeys<T extends string>(props: Readonly<{ options: readonly HappierRadioChoiceOption<T>[]; value: T | null; onChange: (id: T) => void }>) {
  const controls = useRef<Array<Readonly<{ focus: () => void }> | null>>([]);
  const move = (from: number, delta: number) => {
    const count = props.options.length;
    for (let step = 1; step <= count; step += 1) {
      const next = (from + delta * step + count * step) % count;
      const option = props.options[next]!;
      if (option.disabled) continue;
      props.onChange(option.id);
      controls.current[next]?.focus();
      return;
    }
  };
  const tabStop = props.options.some((option) => option.id === props.value)
    ? props.value
    : (props.options[0]?.id ?? null);
  const onKeyDown = (index: number) => (key: string) => {
    if (key === 'ArrowDown' || key === 'ArrowRight') {
      move(index, 1);
      return true;
    }
    if (key === 'ArrowUp' || key === 'ArrowLeft') {
      move(index, -1);
      return true;
    }
    return false;
  };
  return { controls, tabStop, onKeyDown };
}

function HappierChoiceRows<T extends string>(props: HappierRadioChoiceListProps<T>) {
  const typography = useOptionalHappierUiTypography();
  const palette = useOptionalHappierUiPalette(props.theme) ?? resolveHappierUiPalette(props.theme);
  const descriptionIdBase = useId();
  const { controls, tabStop, onKeyDown } = useRadioGroupKeys(props);
  const titleText = resolveHappierPageTextStyle('rowTitle', typography);
  const bodyText = resolveHappierPageTextStyle('rowDescription', typography);
  const metaText = resolveHappierTypeRoleStyle('meta', props.theme, typography);
  const singleLine = props.options.every((option) => option.description === undefined || option.description.length === 0);
  const chosenFill = palette.choiceSelected ?? palette.navigationHover;
  const markOffset = Math.max(0, (HAPPIER_PAGE_TEXT.rowTitle.lineHeight - HAPPIER_RADIO_MARK_METRICS.size) / 2);
  if (props.options.length === 0 && props.loadingRows && props.loadingRows.count > 0) {
    const skeletonColor = palette.skeleton ?? props.theme.colors.control;
    const dividerColor = palette.listRowRule ?? palette.rowDivider;
    const loadingTestID = props.loadingRows.testID;
    const withLeading = props.loadingRows.leading === true;
    return (
      <View
        testID={loadingTestID}
        accessibilityRole="progressbar"
        accessibilityLabel={props.accessibilityLabel}
        aria-busy
        style={[choiceRowStyles.list, { borderColor: palette.sheetBorder, borderRadius: HAPPIER_CHOICE_ROW_METRICS.radiusPx }]}
      >
        {Array.from({ length: props.loadingRows.count }, (_, index) => (
          <View
            key={index}
            testID={loadingTestID === undefined ? undefined : `${loadingTestID}:row:${index}`}
            style={index > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: dividerColor } : null}
          >
            <View style={choiceRowStyles.option}>
              <HappierSkeletonBlock
                color={skeletonColor}
                width={HAPPIER_RADIO_MARK_METRICS.size}
                height={HAPPIER_RADIO_MARK_METRICS.size}
                radius={HAPPIER_RADIO_MARK_METRICS.size / 2}
                style={{ marginTop: markOffset }}
              />
              <View style={choiceRowStyles.text}>
                <View style={[choiceRowStyles.titleLine, { height: HAPPIER_PAGE_TEXT.rowTitle.lineHeight }]}>
                  {withLeading ? (
                    <View style={choiceRowStyles.leading} aria-hidden importantForAccessibility="no-hide-descendants">
                      <HappierSkeletonBlock
                        color={skeletonColor}
                        width={HAPPIER_CHOICE_ROW_METRICS.leadingMarkPx}
                        height={HAPPIER_CHOICE_ROW_METRICS.leadingMarkPx}
                        radius={4}
                      />
                    </View>
                  ) : null}
                  <View style={{ flex: 1, minWidth: 0, justifyContent: 'center' }}>
                    <HappierSkeletonBlock color={skeletonColor} width={index % 2 === 0 ? '42%' : '54%'} height={8} radius={4} />
                  </View>
                </View>
                <View
                  style={{
                    height: HAPPIER_PAGE_TEXT.rowDescription.lineHeight,
                    marginTop: HAPPIER_CHOICE_ROW_METRICS.descriptionGapPx,
                    justifyContent: 'center',
                  }}
                >
                  <HappierSkeletonBlock color={skeletonColor} width={index % 2 === 0 ? '72%' : '64%'} height={8} radius={4} />
                </View>
              </View>
            </View>
          </View>
        ))}
      </View>
    );
  }
  const chosenIndex = props.options.findIndex((option) => option.id === props.value);
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={props.accessibilityLabel}
      aria-label={props.accessibilityLabel}
      style={[choiceRowStyles.list, { borderColor: palette.sheetBorder, borderRadius: HAPPIER_CHOICE_ROW_METRICS.radiusPx }]}
    >
      {props.options.map((option, index) => {
        const selected = index === chosenIndex;
        const disabled = props.disabled === true || option.disabled === true;
        const described = option.description !== undefined && option.description.length > 0;
        const descriptionId = `${descriptionIdBase}-${option.id}-description`;
        const testID = option.testID ?? (props.testIDPrefix ? `${props.testIDPrefix}:${option.id}` : undefined);
        // A hairline between rows, gone on either side of the chosen row: its fill is the edge there.
        const ruled = index > 0 && !selected && index - 1 !== chosenIndex;
        const hint = [option.description, option.tag, option.trailingTone === 'quiet' ? option.trailing : undefined].filter((part): part is string => part !== undefined && part.length > 0).join(', ');
        return (
          <View
            key={option.id}
            testID={testID === undefined ? undefined : `${testID}:row`}
            style={[
              index > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: ruled ? palette.listRowRule ?? palette.rowDivider : 'transparent' } : null,
              selected ? { backgroundColor: chosenFill } : null,
            ]}
          >
            <HappierPressable
              testID={testID}
              controlRef={(instance) => {
                controls.current[index] = instance;
              }}
              accessibilityRole="radio"
              accessibilityLabel={option.title}
              {...(hint.length > 0 ? { accessibilityHint: hint } : {})}
              {...(described ? { describedById: descriptionId } : {})}
              checked={selected}
              tabIndex={option.id === tabStop ? 0 : -1}
              disabled={disabled}
              onPress={() => props.onChange(option.id)}
              onKeyDown={onKeyDown(index)}
              style={[choiceRowStyles.option, singleLine ? choiceRowStyles.singleLine : null, disabled ? { opacity: CHOICE_ROW_DISABLED_OPACITY } : null]}
            >
              <HappierRadioMark selected={selected} theme={props.theme} style={{ marginTop: markOffset }} />
              <View style={choiceRowStyles.text}>
                <View style={choiceRowStyles.titleLine}>
                  {option.leading === undefined || option.leading === null ? null : (
                    <View style={choiceRowStyles.leading} aria-hidden importantForAccessibility="no-hide-descendants">{option.leading}</View>
                  )}
                  {/* A long title ("OpenAI-compatible endpoint") wraps beside a tag or end fact on a phone, never clipping. */}
                  <HappierText numberOfLines={2} style={{ ...titleText, color: props.theme.colors.text, flexShrink: 1 }}>
                    {option.title}
                  </HappierText>
                  {option.tag ? (
                    <HappierText numberOfLines={1} style={{ ...metaText, color: props.theme.colors.mutedText, flexShrink: 0 }}>
                      {option.tag}
                    </HappierText>
                  ) : null}
                </View>
                {described ? (
                  <HappierText nativeID={descriptionId} style={{ ...bodyText, color: props.theme.colors.secondaryText, marginTop: HAPPIER_CHOICE_ROW_METRICS.descriptionGapPx }}>
                    {option.description}
                  </HappierText>
                ) : null}
              </View>
              {option.trailing && option.trailingTone === 'quiet' ? (
                <HappierText
                  numberOfLines={1}
                  style={{
                    ...metaText,
                    color: props.theme.colors.mutedText,
                    flexShrink: 0,
                    marginTop: Math.max(0, (HAPPIER_PAGE_TEXT.rowTitle.lineHeight - (metaText.lineHeight ?? HAPPIER_PAGE_TEXT.rowTitle.lineHeight)) / 2),
                  }}
                >
                  {option.trailing}
                </HappierText>
              ) : option.trailing ? (
                <HappierText
                  tabularNumbers
                  style={{
                    ...titleText,
                    color: option.trailingTone === 'warning' ? props.theme.statusText?.warning ?? props.theme.colors.warning : props.theme.colors.text,
                    flexShrink: 0,
                  }}
                >
                  {option.trailing}
                  {option.trailingUnit ? (
                    <HappierText style={{ ...titleText, fontWeight: bodyText.fontWeight, color: props.theme.colors.mutedText }}>{option.trailingUnit}</HappierText>
                  ) : null}
                </HappierText>
              ) : null}
            </HappierPressable>
            {selected && option.detail !== undefined && option.detail !== null ? (
              <View style={choiceRowStyles.detail}>{option.detail}</View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

const choiceRowStyles = StyleSheet.create({
  list: { borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  option: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: HAPPIER_CHOICE_ROW_METRICS.columnGapPx,
    paddingVertical: HAPPIER_CHOICE_ROW_METRICS.paddingVerticalPx,
    paddingHorizontal: HAPPIER_CHOICE_ROW_METRICS.paddingHorizontalPx,
  },
  singleLine: { paddingVertical: HAPPIER_CHOICE_ROW_METRICS.singleLinePaddingVerticalPx },
  text: { flex: 1, minWidth: 0 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: HAPPIER_CHOICE_ROW_METRICS.titleGapPx, minWidth: 0 },
  leading: {
    width: HAPPIER_CHOICE_ROW_METRICS.leadingMarkPx,
    height: HAPPIER_CHOICE_ROW_METRICS.leadingMarkPx,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  // Under the text column: past the row inset, the mark and the gap after it.
  detail: {
    paddingLeft: HAPPIER_CHOICE_ROW_METRICS.paddingHorizontalPx + HAPPIER_RADIO_MARK_METRICS.size + HAPPIER_CHOICE_ROW_METRICS.columnGapPx,
    paddingRight: HAPPIER_CHOICE_ROW_METRICS.paddingHorizontalPx,
    paddingBottom: HAPPIER_CHOICE_ROW_METRICS.paddingVerticalPx,
    gap: HAPPIER_CHOICE_ROW_METRICS.paddingVerticalPx,
  },
});
