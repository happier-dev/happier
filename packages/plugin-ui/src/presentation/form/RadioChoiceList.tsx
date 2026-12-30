import { Fragment, useId, useRef, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { resolveHappierUiPalette, useOptionalHappierUiPalette, useOptionalHappierUiTypography } from '../../environment/context.js';
import { HAPPIER_RADIUS_V1 } from '../../environment/radius.js';
import { HAPPIER_SPACE_STEPS } from '../../environment/spacing.js';
import type { HappierUiTheme } from '../../environment/types.js';
import { resolveHappierRovingTabStop } from '../collection/semantics.js';
import { HappierPressable } from '../interaction/Pressable.js';
import { happierFocusRingStyle } from '../interaction/focusVisible.js';
import { HappierSkeletonRows } from '../feedback/Skeleton.js';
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
  /** The least a row's text keeps beside its own `action`; below it the action stands under the text. */
  actionTextMinWidthPx: 240,
  /** Between the leading mark, the title and its tag on the title line. */
  titleGapPx: HAPPIER_SPACE_STEPS.s8,
  /** From the title line to the description. */
  descriptionGapPx: HAPPIER_SPACE_STEPS.s2,
  /** The leading mark's box: a brand or glyph at the radio's size. */
  leadingMarkPx: 16,
});

/** A choice row without the list's frame (`presentation="open"`): who or what to choose stands on the window itself. */
export const HAPPIER_OPEN_CHOICE_ROW_METRICS = Object.freeze({
  minHeightPx: 52,
  paddingVerticalPx: 7,
  /** The row's fill reaches this far past the text's edge, so the mark lines up with the window's text. */
  bleedPx: HAPPIER_SPACE_STEPS.s10,
  gapPx: HAPPIER_SPACE_STEPS.s2,
  /** The box of the mark in front: a person's picture or an agent's brand, centred on the whole row. */
  leadingBoxPx: 28,
});

/** A choice row inside a small window over the page (`presentation="menu"`, QA lab `.rt-trpop .it`): a menu row that holds a radio. */
const MENU_CHOICE_ROW_METRICS = Object.freeze({
  minHeightPx: 34,
  paddingVerticalPx: HAPPIER_SPACE_STEPS.s6,
  paddingHorizontalPx: HAPPIER_SPACE_STEPS.s12,
  columnGapPx: HAPPIER_SPACE_STEPS.s10,
  /** From the title to its count. */
  tagGapPx: HAPPIER_SPACE_STEPS.s6,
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
  /**
   * `presentation="rows"` only: one small control of the row's own (a profile that can't be chosen offers "Make a copy"),
   * beside the option and never part of its radio. It stands at the row's end, or under the text where the row is narrow.
   */
  action?: ReactNode;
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
     * chosen row is filled edge to edge with the lightest selection and opens its `detail` inside it. `open`: the same
     * rows without frame or hairlines, a larger mark in front and the radio mark at the row's end. `menu`: the rows of
     * a small window over the page, edge to edge in it, at a menu's size: a title with its count and one quiet line.
     */
    presentation?: 'compact' | 'rows' | 'open' | 'menu';
    /**
     * Rows presentation only: the flow has moved on inside the chosen option. Only its `detail` is drawn, without
     * rows, border or inset, and it stays mounted across the change, so what a person entered there is kept.
     */
    detailOnly?: boolean;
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
 * The chosen option holds the group's tab stop if available; otherwise the first available option
 * does. Arrow keys move and choose, and each option announces its checked state. The mark is the
 * shared `HappierRadioMark`.
 */
export function HappierRadioChoiceList<T extends string>(props: HappierRadioChoiceListProps<T>) {
  return props.presentation && props.presentation !== 'compact' ? <HappierChoiceRows {...props} /> : <HappierCompactRadioChoices {...props} />;
}

function HappierCompactRadioChoices<T extends string>(props: HappierRadioChoiceListProps<T>) {
  const typography = useOptionalHappierUiTypography();
  const descriptionIdBase = useId();
  const { controls, tabStop, onKeyDown } = useRadioGroupKeys(props);
  const titleText = resolveHappierPageTextStyle('rowTitle', typography);
  const descriptionText = resolveHappierPageTextStyle('rowDescription', typography);
  // The mark centres on the title's first line, not on the whole title-and-description block.
  const describedMarkOffset = firstTitleLineOffset(HAPPIER_RADIO_MARK_METRICS.size);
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
            tabIndex={index === tabStop ? 0 : -1}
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
function useRadioGroupKeys<T extends string>(props: Pick<HappierRadioChoiceListProps<T>, 'options' | 'value' | 'onChange' | 'disabled'>) {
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
  const tabStop = props.disabled ? null : resolveHappierRovingTabStop({
    entries: props.options.map(option => ({ disabled: option.disabled === true })),
    selectedIndex: props.options.findIndex(option => option.id === props.value),
  });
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
  const palette = useOptionalHappierUiPalette(props.theme) ?? resolveHappierUiPalette(props.theme);
  const descriptionIdBase = useId();
  const { controls, tabStop, onKeyDown } = useRadioGroupKeys(props);
  const singleLine = props.options.every((option) => option.description === undefined || option.description.length === 0);
  const chosenFill = props.presentation === 'menu' ? palette.navigationSelected : palette.choiceSelected ?? palette.navigationHover;
  const markOffset = firstTitleLineOffset(HAPPIER_RADIO_MARK_METRICS.size);
  const open = props.presentation === 'open';
  const menu = props.presentation === 'menu';
  const listStyle = menu ? null : open ? choiceRowStyles.openList
    : [choiceRowStyles.list, { borderColor: palette.sheetBorder, borderRadius: HAPPIER_CHOICE_ROW_METRICS.radiusPx }];
  if (props.options.length === 0 && props.loadingRows && props.loadingRows.count > 0) {
    const loadingTestID = props.loadingRows.testID;
    return (
      <View style={listStyle}>
        <HappierSkeletonRows
          testID={loadingTestID}
          rowTestID={loadingTestID === undefined ? undefined : (index) => `${loadingTestID}:row:${index}`}
          rows={props.loadingRows.count}
          theme={props.theme}
          accessibilityLabel={props.accessibilityLabel}
          rowBox={open ? { minHeight: HAPPIER_OPEN_CHOICE_ROW_METRICS.minHeightPx, paddingVertical: HAPPIER_OPEN_CHOICE_ROW_METRICS.paddingVerticalPx }
            : { minHeight: 0, paddingVertical: HAPPIER_CHOICE_ROW_METRICS.paddingVerticalPx }}
          lineHeights={[HAPPIER_PAGE_TEXT.rowTitle.lineHeight, HAPPIER_PAGE_TEXT.rowDescription.lineHeight]}
          dividerColor={open ? 'transparent' : palette.listRowRule ?? palette.rowDivider}
          dividerPlacement="between"
          geometry={open ? {
            insetStart: HAPPIER_OPEN_CHOICE_ROW_METRICS.bleedPx,
            insetEnd: HAPPIER_OPEN_CHOICE_ROW_METRICS.bleedPx,
            glyphColumn: HAPPIER_OPEN_CHOICE_ROW_METRICS.leadingBoxPx,
            glyphSize: HAPPIER_OPEN_CHOICE_ROW_METRICS.leadingBoxPx - HAPPIER_SPACE_STEPS.s4,
            glyphShape: 'round',
            gap: HAPPIER_CHOICE_ROW_METRICS.columnGapPx,
          } : {
            insetStart: HAPPIER_CHOICE_ROW_METRICS.paddingHorizontalPx,
            insetEnd: HAPPIER_CHOICE_ROW_METRICS.paddingHorizontalPx,
            glyphColumn: HAPPIER_RADIO_MARK_METRICS.size,
            glyphSize: HAPPIER_RADIO_MARK_METRICS.size,
            glyphShape: 'round',
            glyphOffsetTop: markOffset,
            align: 'top',
            gap: HAPPIER_CHOICE_ROW_METRICS.columnGapPx,
            lineGap: HAPPIER_CHOICE_ROW_METRICS.descriptionGapPx,
            dividerFullBleed: true,
            ...(props.loadingRows.leading ? {
              titleLeading: { size: HAPPIER_CHOICE_ROW_METRICS.leadingMarkPx, gap: HAPPIER_CHOICE_ROW_METRICS.titleGapPx },
            } : {}),
          }}
        />
      </View>
    );
  }
  const chosenIndex = props.options.findIndex((option) => option.id === props.value);
  // The chosen row's detail keeps its place in the tree in both forms; only what surrounds it goes.
  const detailOnly = props.detailOnly === true;
  return (
    <View
      {...(detailOnly ? {} : {
        accessibilityRole: 'radiogroup' as const,
        accessibilityLabel: props.accessibilityLabel,
        'aria-label': props.accessibilityLabel,
      })}
      style={detailOnly ? null : listStyle}
    >
      {props.options.map((option, index) => {
        const selected = index === chosenIndex;
        if (detailOnly && !selected) return null;
        const disabled = props.disabled === true || option.disabled === true;
        const described = option.description !== undefined && option.description.length > 0;
        const descriptionId = `${descriptionIdBase}-${option.id}-description`;
        const testID = option.testID ?? (props.testIDPrefix ? `${props.testIDPrefix}:${option.id}` : undefined);
        // A hairline between rows, gone on either side of the chosen row: its fill is the edge there.
        const ruled = index > 0 && !selected && index - 1 !== chosenIndex;
        const acts = !open && !detailOnly && option.action !== undefined && option.action !== null;
        const hint = [option.description, option.tag, option.trailingTone === 'quiet' ? option.trailing : undefined].filter((part): part is string => part !== undefined && part.length > 0).join(', ');
        return (
          <View
            key={option.id}
            testID={testID === undefined ? undefined : `${testID}:row`}
            style={detailOnly ? null : open || menu ? [open ? choiceRowStyles.openRow : null, selected ? { backgroundColor: chosenFill } : null] : [
              index > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: ruled ? palette.listRowRule ?? palette.rowDivider : 'transparent' } : null,
              selected ? { backgroundColor: chosenFill } : null,
              acts ? choiceRowStyles.actionRow : null,
            ]}
          >
            {detailOnly ? null : <HappierPressable
              testID={testID}
              controlRef={(instance) => {
                controls.current[index] = instance;
              }}
              accessibilityRole="radio"
              accessibilityLabel={option.title}
              {...(hint.length > 0 ? { accessibilityHint: hint } : {})}
              {...(described ? { describedById: descriptionId } : {})}
              checked={selected}
              tabIndex={index === tabStop ? 0 : -1}
              disabled={disabled}
              onPress={() => props.onChange(option.id)}
              onKeyDown={onKeyDown(index)}
              style={({ focused, hovered }) => [
                choiceRowStyles.option,
                singleLine ? choiceRowStyles.singleLine : null,
                open ? choiceRowStyles.openOption : null,
                menu ? choiceRowStyles.menuOption : null,
                acts ? choiceRowStyles.optionBesideAction : null,
                (open || menu) && hovered && !selected && !disabled ? { backgroundColor: palette.navigationHover } : null,
                disabled ? { opacity: CHOICE_ROW_DISABLED_OPACITY } : null,
                happierFocusRingStyle({ visible: focused, color: props.theme.colors.focus, placement: 'inset' }),
              ]}
            >
              <ChoiceRowFace option={option} selected={selected} theme={props.theme} open={open} menu={menu} {...(described ? { descriptionId } : {})} />
            </HappierPressable>}
            {acts ? <View style={choiceRowStyles.action}>{option.action}</View> : null}
            {selected && option.detail !== undefined && option.detail !== null ? (
              <View style={detailOnly ? null : open ? choiceRowStyles.openDetail : choiceRowStyles.detail}>{option.detail}</View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

/** What a choice row draws: its mark, title line, description and trailing fact. The row around it owns the control. */
function ChoiceRowFace({ option, selected, theme, descriptionId, open, menu }: Readonly<{
  option: HappierRadioChoiceOption;
  selected: boolean;
  theme: HappierUiTheme;
  descriptionId?: string;
  open?: boolean;
  menu?: boolean;
}>) {
  const typography = useOptionalHappierUiTypography();
  const metaText = resolveHappierTypeRoleStyle('meta', theme, typography);
  const titleText = resolveHappierPageTextStyle(menu ? 'rowDescription' : 'rowTitle', typography);
  const bodyText = menu ? metaText : resolveHappierPageTextStyle('rowDescription', typography);
  const metaOffset = firstTitleLineOffset(metaText.lineHeight ?? HAPPIER_PAGE_TEXT.rowTitle.lineHeight);
  const leads = option.leading !== undefined && option.leading !== null;
  return (
    <>
      {open ? leads ? <View style={choiceRowStyles.openLeading} aria-hidden importantForAccessibility="no-hide-descendants">{option.leading}</View> : null
        : <HappierRadioMark selected={selected} theme={theme} style={{ marginTop: firstTitleLineOffset(HAPPIER_RADIO_MARK_METRICS.size) }} />}
      <View style={choiceRowStyles.text}>
        <View style={[choiceRowStyles.titleLine, menu ? choiceRowStyles.menuTitleLine : null]}>
          {open || !leads ? null : (
            <View style={choiceRowStyles.leading} aria-hidden importantForAccessibility="no-hide-descendants">{option.leading}</View>
          )}
          {/* A long title ("OpenAI-compatible endpoint") wraps beside a tag or end fact on a phone, never clipping. */}
          <HappierText numberOfLines={2} style={{ ...titleText, color: theme.colors.text, flexShrink: 1 }}>
            {option.title}
          </HappierText>
          {option.tag ? (
            <HappierText numberOfLines={1} tabularNumbers={menu} style={{ ...(menu ? titleText : metaText), color: theme.colors.mutedText, flexShrink: 0, marginTop: menu ? 0 : metaOffset }}>
              {option.tag}
            </HappierText>
          ) : null}
        </View>
        {option.description ? (
          <HappierText nativeID={descriptionId} style={{ ...bodyText, color: theme.colors.secondaryText, marginTop: open || menu ? 0 : HAPPIER_CHOICE_ROW_METRICS.descriptionGapPx }}>
            {option.description}
          </HappierText>
        ) : null}
      </View>
      {option.trailing && option.trailingTone === 'quiet' ? (
        <HappierText
          numberOfLines={1}
          style={{
            ...metaText,
            color: theme.colors.mutedText,
            flexShrink: 0,
            marginTop: metaOffset,
          }}
        >
          {option.trailing}
        </HappierText>
      ) : option.trailing ? (
        <HappierText
          tabularNumbers
          style={{
            ...titleText,
            color: option.trailingTone === 'warning' ? theme.statusText?.warning ?? theme.colors.warning : theme.colors.text,
            flexShrink: 0,
          }}
        >
          {option.trailing}
          {option.trailingUnit ? (
            <HappierText style={{ ...titleText, fontWeight: bodyText.fontWeight, color: theme.colors.mutedText }}>{option.trailingUnit}</HappierText>
          ) : null}
        </HappierText>
      ) : null}
      {open ? <HappierRadioMark selected={selected} theme={theme} /> : null}
    </>
  );
}

/**
 * A choice row's face for a list that owns the choosing itself (the host's windowed list): the same insets, mark and
 * text as a row of `presentation="rows"`, without a control of its own.
 */
export function HappierChoiceRowBody(props: Readonly<{
  option: HappierRadioChoiceOption;
  selected: boolean;
  /** A hairline above the row, which the chosen row and the one after it go without. */
  ruled: boolean;
  theme: HappierUiTheme;
}>) {
  const palette = useOptionalHappierUiPalette(props.theme) ?? resolveHappierUiPalette(props.theme);
  return (
    <View
      style={[
        choiceRowStyles.option,
        choiceRowStyles.windowed,
        { borderTopColor: props.ruled ? palette.listRowRule ?? palette.rowDivider : 'transparent' },
      ]}
    >
      <ChoiceRowFace option={props.option} selected={props.selected} theme={props.theme} />
    </View>
  );
}

/** Centres something shorter than a title line on the title's first line. */
function firstTitleLineOffset(height: number): number {
  return Math.max(0, (HAPPIER_PAGE_TEXT.rowTitle.lineHeight - height) / 2);
}

const choiceRowStyles = StyleSheet.create({
  list: { borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  option: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    borderRadius: HAPPIER_CHOICE_ROW_METRICS.radiusPx,
    gap: HAPPIER_CHOICE_ROW_METRICS.columnGapPx,
    paddingVertical: HAPPIER_CHOICE_ROW_METRICS.paddingVerticalPx,
    paddingHorizontal: HAPPIER_CHOICE_ROW_METRICS.paddingHorizontalPx,
  },
  openList: { gap: HAPPIER_OPEN_CHOICE_ROW_METRICS.gapPx, marginHorizontal: -HAPPIER_OPEN_CHOICE_ROW_METRICS.bleedPx },
  openRow: { borderRadius: HAPPIER_CHOICE_ROW_METRICS.radiusPx },
  openOption: {
    alignItems: 'center',
    minHeight: HAPPIER_OPEN_CHOICE_ROW_METRICS.minHeightPx,
    paddingVertical: HAPPIER_OPEN_CHOICE_ROW_METRICS.paddingVerticalPx,
    paddingHorizontal: HAPPIER_OPEN_CHOICE_ROW_METRICS.bleedPx,
  },
  menuOption: {
    minHeight: MENU_CHOICE_ROW_METRICS.minHeightPx,
    paddingVertical: MENU_CHOICE_ROW_METRICS.paddingVerticalPx,
    paddingHorizontal: MENU_CHOICE_ROW_METRICS.paddingHorizontalPx,
    gap: MENU_CHOICE_ROW_METRICS.columnGapPx,
    borderRadius: 0,
  },
  menuTitleLine: { gap: MENU_CHOICE_ROW_METRICS.tagGapPx },
  openLeading: { width: HAPPIER_OPEN_CHOICE_ROW_METRICS.leadingBoxPx, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  openDetail: {
    paddingLeft: HAPPIER_OPEN_CHOICE_ROW_METRICS.bleedPx + HAPPIER_OPEN_CHOICE_ROW_METRICS.leadingBoxPx + HAPPIER_CHOICE_ROW_METRICS.columnGapPx,
    paddingRight: HAPPIER_OPEN_CHOICE_ROW_METRICS.bleedPx,
    paddingBottom: HAPPIER_CHOICE_ROW_METRICS.paddingVerticalPx,
    gap: HAPPIER_CHOICE_ROW_METRICS.paddingVerticalPx,
  },
  // The action wraps under the text column when the row can't hold both; the row keeps its lower inset either way.
  actionRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', paddingBottom: HAPPIER_CHOICE_ROW_METRICS.paddingVerticalPx },
  optionBesideAction: { flexGrow: 1, flexShrink: 1, flexBasis: HAPPIER_CHOICE_ROW_METRICS.actionTextMinWidthPx, paddingBottom: 0 },
  action: {
    marginTop: HAPPIER_CHOICE_ROW_METRICS.paddingVerticalPx,
    marginLeft: HAPPIER_CHOICE_ROW_METRICS.paddingHorizontalPx + HAPPIER_RADIO_MARK_METRICS.size + HAPPIER_CHOICE_ROW_METRICS.columnGapPx,
    marginRight: HAPPIER_CHOICE_ROW_METRICS.paddingHorizontalPx,
  },
  windowed: { borderRadius: 0, borderTopWidth: StyleSheet.hairlineWidth },
  singleLine: { paddingVertical: HAPPIER_CHOICE_ROW_METRICS.singleLinePaddingVerticalPx },
  text: { flex: 1, minWidth: 0 },
  // A title may wrap: its mark and tag belong to the first line, level with the radio.
  titleLine: { flexDirection: 'row', alignItems: 'flex-start', gap: HAPPIER_CHOICE_ROW_METRICS.titleGapPx, minWidth: 0 },
  leading: {
    width: HAPPIER_CHOICE_ROW_METRICS.leadingMarkPx,
    height: HAPPIER_CHOICE_ROW_METRICS.leadingMarkPx,
    marginTop: firstTitleLineOffset(HAPPIER_CHOICE_ROW_METRICS.leadingMarkPx),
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
