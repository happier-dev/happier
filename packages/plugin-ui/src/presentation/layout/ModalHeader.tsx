import { useThemeSurfaceBinding } from '../themeSurfaceBinding.js';
import type { ReactNode } from 'react';
import { Platform, StyleSheet, View } from 'react-native';

import {
  useOptionalHappierUiTheme,
  useOptionalHappierUiTypography,
} from '../../environment/context.js';
import type { HappierPortableStyle, HappierStyleProp } from '../portableTypes.js';
import { resolveHappierTypeRoleStyle } from '../text/typeRole.js';
import { HappierText } from '../text/Text.js';
import { HAPPIER_FLOW_SHEET_PLACEMENT } from './pageMetrics.js';
import {
  resolveHappierTypeScale,
  HAPPIER_TYPE_WEIGHT,
} from '../text/typeScale.js';
import { HAPPIER_BALANCED_TEXT_WRAP } from '../text/balancedTextWrap.js';

/**
 * The spacing steps the title band is drawn with. A same-realm host passes its own density-scaled
 * steps (Happier core's `theme.space`); absent, the standard steps apply.
 */
export type HappierModalHeaderSpace = Readonly<{
  s2: number;
  s6: number;
  s8: number;
  s10: number;
  s12: number;
  s16: number;
  s20: number;
  s48: number;
}>;

/** The standard steps and the band's fixed geometry. */
export const HAPPIER_MODAL_HEADER_METRICS = Object.freeze({
  /** The band's least height: one title line beside a close control. */
  minHeightPx: 52,
  /** The top inset when a subtitle (or the stacked phone layout) hangs the text from the top edge. */
  textTopInsetPx: 14,
  space: Object.freeze({
    s2: 2,
    s6: 6,
    s8: 8,
    s10: 10,
    s12: 12,
    s16: 16,
    s20: 20,
    s48: 48,
  }) satisfies HappierModalHeaderSpace,
  /** The `question` head: its centred column and the area the host's band texture covers behind it. */
  question: Object.freeze({
    /** The title and lead column; a longer question wraps, balanced, inside it. */
    textMaxWidthPx: 440,
    /** From the sheet's top edge; the texture fades out over it, so it reaches behind the first fields. */
    bandHeightPx: 190,
    /** From the lead to the body's first field (deploy-flow-final: subtitle bottom to the first label). */
    bodyGapPx: 24,
    /** The close control's inset from the sheet's top and right edges (its 26 px square centred 30 px in). */
    closeInsetPx: 17,
    /**
     * A phone's bottom sheet (deploy-flow-final f-*-390): under the frame's 17 px grabber zone the dots stand 28 from
     * the sheet's top, the title 21 under them, the body 20 under the lead, the words on the sheet's 20 px gutter, and
     * the close glyph 19 down and 26 in.
     */
    compact: Object.freeze({
      topInsetPx: 11,
      titleGapPx: 21,
      bodyGapPx: 20,
      gutterPx: HAPPIER_FLOW_SHEET_PLACEMENT.phoneGutterPx,
      closeTopPx: -2,
      closeRightPx: 22,
      backLeftPx: 12,
    }),
  }),
});

/** Keeps the question header's controls at their resting positions while its words scroll. */
export function HappierPinnedQuestionHeaderControls(props: Readonly<{
  leading?: ReactNode;
  close: ReactNode;
  compact: boolean;
  backingColor?: string;
}>) {
  const { compact, backingColor } = props;
  const metrics = HAPPIER_MODAL_HEADER_METRICS.question;
  const backing = backingColor === undefined ? null : (
    <View testID="modal-card-header-control-ground" pointerEvents="none"
      style={[StyleSheet.absoluteFill, { borderRadius: 999, backgroundColor: backingColor }]} />
  );
  return (
    <View testID="modal-card-header-controls" pointerEvents="box-none" style={{
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      zIndex: 1,
      flexDirection: 'row',
      justifyContent: 'space-between',
      paddingTop: HAPPIER_FLOW_SHEET_PLACEMENT.phoneGrabberZonePx + (compact ? metrics.compact.closeTopPx : metrics.closeInsetPx),
      paddingLeft: compact ? metrics.compact.backLeftPx : metrics.closeInsetPx,
      paddingRight: compact ? metrics.compact.closeRightPx : metrics.closeInsetPx,
    }}>
      {props.leading ? <View>{backing}{props.leading}</View> : <View pointerEvents="none" />}
      {props.close ? <View>{backing}{props.close}</View> : null}
    </View>
  );
}

/**
 * `band`: the task-modal title band (title on the left, close beside it).
 * `question`: a flow sheet's head. The step's question is the centred title with its lead close under it, an
 * optional top slot above it (the flow's step dots, a result's fact line, a mark), the host's band texture behind
 * it and the close control in the top-right corner. Every flow step, run and result shares this one rhythm.
 */
export type HappierModalHeaderPresentation = 'band' | 'question';

export type HappierModalHeaderLayout = 'row' | 'stacked';

/**
 * The phone rule. A phone card is too narrow to share one row between the title and wide actions (a
 * machine chip squeezed the title into a two-word column), so on a compact card with both a title and
 * actions the title keeps the row with the close control and the subtitle and the actions take the
 * full width beneath it. Everything else stays on one row.
 */
export function resolveHappierModalHeaderLayout(
  input: Readonly<{
    compact: boolean;
    hasTitle: boolean;
    hasActions: boolean;
  }>,
): HappierModalHeaderLayout {
  return input.compact && input.hasTitle && input.hasActions
    ? 'stacked'
    : 'row';
}

export type HappierModalHeaderTextRender = (input: Readonly<{
  role: 'title' | 'subtitle';
  /** `question`: the title is the step's question (display scale) and the subtitle its lead, both centred. */
  presentation: HappierModalHeaderPresentation;
  /** A string, or a caller's inline nodes the role's text style applies to. */
  children: ReactNode;
  testID?: string;
}>) => ReactNode;

export type HappierModalHeaderProps = Readonly<{
  /** Absent, the `band`. */
  presentation?: HappierModalHeaderPresentation;
  /** `question` only: the slot above the title (the flow's step dots, a result's done dots and fact line). */
  top?: ReactNode;
  /**
   * `question` only: the host's brand texture, laid behind the head over the band area
   * (`HAPPIER_MODAL_HEADER_METRICS.question.bandHeightPx`). It never takes input.
   */
  backdrop?: ReactNode;
  /** A leading identity mark before the title. */
  leading?: ReactNode;
  /**
   * `above`: the leading slot is a way back, not a mark. On a compact card it takes its own row with the close
   * control and the title and subtitle stand beneath it on the page gutter; a wide card keeps one row.
   */
  leadingPlacement?: 'above' | null;
  /** Drawn in the heading step through `renderText`. */
  title?: ReactNode;
  /** One line under the title saying what the dialog is for or what it acts on. */
  subtitle?: ReactNode;
  /** Context controls beside the title (a machine chip); they move beneath it on a compact card. */
  actions?: ReactNode;
  /**
   * `icons`: the actions are only small icon buttons, so they stay on the title's own line on a phone too. They keep
   * their size and a long title wraps beside them, with the subtitle close under it.
   */
  actionsFit?: 'icons';
  /** The close control, already drawn by the adapter. Absent, the band has none. */
  close?: ReactNode;
  /**
   * The card is a phone's (narrow) card. The caller decides it from its own device owner; the header
   * owns what changes ({@link resolveHappierModalHeaderLayout}).
   */
  compact?: boolean;
  space?: HappierModalHeaderSpace;
  /** How the title and subtitle are drawn; absent, the environment theme and typography draw them. */
  renderText?: HappierModalHeaderTextRender;
  testID?: string;
  titleTestID?: string;
  subtitleTestID?: string;
  style?: HappierStyleProp;
}>;

function useDefaultModalHeaderText(): HappierModalHeaderTextRender {
  const theme = useOptionalHappierUiTheme();
  const typography = useOptionalHappierUiTypography();
  return (input) => {
    const question = input.presentation === 'question';
    const role = input.role === 'title' ? (question ? 'display' : 'heading') : question ? 'reading' : 'body';
    return (
      <HappierText
        testID={input.testID}
        accessibilityRole={input.role === 'title' ? 'header' : undefined}
        style={[
          theme === null ? resolveUnhostedRoleStyle(role) : resolveHappierTypeRoleStyle(role, theme, typography),
          theme === null ? null : { color: input.role === 'title' ? theme.colors.text : theme.colors.secondaryText },
          question ? QUESTION_TEXT_STYLE : null,
        ]}
      >
        {input.children}
      </HappierText>
    );
  };
}

/** The heading's line height, so a mark beside a two-line title block centres on the title's own line. */
function useModalHeaderTitleLineHeight(): number | undefined {
  const theme = useOptionalHappierUiTheme();
  const typography = useOptionalHappierUiTypography();
  const style = theme === null ? resolveUnhostedRoleStyle('heading') : resolveHappierTypeRoleStyle('heading', theme, typography);
  return typeof style.lineHeight === 'number' ? style.lineHeight : undefined;
}

// The question and its lead wrap balanced on web (lab `.hd3 .tt, .hd3 .ld`); a host drawing its own text spreads
// HAPPIER_BALANCED_TEXT_WRAP into it. Native wraps greedily (no balanced wrapping there).
const QUESTION_TEXT_STYLE = Object.freeze({ textAlign: 'center', ...HAPPIER_BALANCED_TEXT_WRAP }) satisfies HappierPortableStyle;

function resolveUnhostedRoleStyle(role: 'display' | 'heading' | 'reading' | 'body'): HappierPortableStyle {
  const step = resolveHappierTypeScale(role, Platform.OS);
  return { fontSize: step.fontSize, lineHeight: step.lineHeight, letterSpacing: step.letterSpacing, fontWeight: HAPPIER_TYPE_WEIGHT[step.weight] };
}

function renderSlot(
  slot: ReactNode,
  role: 'title' | 'subtitle',
  presentation: HappierModalHeaderPresentation,
  renderText: HappierModalHeaderTextRender,
  testID: string | undefined,
): ReactNode {
  if (slot === null || slot === undefined || slot === false) return null;
  return renderText({ role, presentation, children: slot, testID });
}

function hasSlot(slot: ReactNode): boolean {
  return slot !== null && slot !== undefined && slot !== false;
}

/**
 * The task-modal title band shared by Happier's own dialogs and plugin dialogs: a compact row — leading
 * mark, title and subtitle, optional actions, close — with no divider, so the content starts right
 * under it. On a compact (phone) card with actions it recomposes rather than squeezing the title.
 */
export function HappierModalHeader(props: HappierModalHeaderProps) {
  const surfaceBinding = useThemeSurfaceBinding({ surface: 'dialog', part: 'header' });
  const defaultRenderText = useDefaultModalHeaderText();
  const titleLineHeight = useModalHeaderTitleLineHeight();
  const renderText = props.renderText ?? defaultRenderText;
  const space = props.space ?? HAPPIER_MODAL_HEADER_METRICS.space;
  const presentation = props.presentation ?? 'band';
  const title = renderSlot(props.title, 'title', presentation, renderText, props.titleTestID);
  const subtitle = renderSlot(
    props.subtitle,
    'subtitle',
    presentation,
    renderText,
    props.subtitleTestID,
  );
  const hasTitle = title !== null || subtitle !== null;
  const hasActions =
    props.actions !== null &&
    props.actions !== undefined &&
    props.actions !== false;
  const iconActions = props.actionsFit === 'icons';
  const close = props.close ?? null;

  if (!hasTitle && !props.leading && !hasActions && close === null && !hasSlot(props.top)) return null;

  const testID = props.testID ?? 'modal-card-header';
  if (presentation === 'question') {
    const hasTop = hasSlot(props.top);
    const phone = props.compact === true ? HAPPIER_MODAL_HEADER_METRICS.question.compact : null;
    return (
      <View
        testID={testID}
        {...{ dataSet: surfaceBinding.dataSet }}
        style={[{ paddingBottom: phone?.bodyGapPx ?? HAPPIER_MODAL_HEADER_METRICS.question.bodyGapPx }, props.style, surfaceBinding.style]}
      >
        {hasSlot(props.backdrop) ? (
          <View
            testID={`${testID}-backdrop`}
            pointerEvents="none"
            aria-hidden
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={{ position: 'absolute', top: 0, left: 0, right: 0, height: HAPPIER_MODAL_HEADER_METRICS.question.bandHeightPx }}
          >
            {props.backdrop}
          </View>
        ) : null}
        {hasTop ? (
          <View testID={`${testID}-top`} style={{ alignItems: 'center', paddingTop: phone?.topInsetPx ?? space.s16, paddingHorizontal: phone?.gutterPx ?? space.s48 }}>
            {props.top}
          </View>
        ) : null}
        {title !== null || subtitle !== null ? (
          <View style={{ alignItems: 'center', paddingTop: hasTop ? phone?.titleGapPx ?? space.s12 : space.s20, paddingHorizontal: phone?.gutterPx ?? space.s48 }}>
            <View style={{ width: '100%', maxWidth: HAPPIER_MODAL_HEADER_METRICS.question.textMaxWidthPx, alignItems: 'center', gap: space.s6 }}>
              {title}
              {subtitle}
            </View>
          </View>
        ) : null}
        {close !== null ? (
          <View testID={`${testID}-close-slot`} style={{ position: 'absolute', top: phone?.closeTopPx ?? HAPPIER_MODAL_HEADER_METRICS.question.closeInsetPx, right: phone?.closeRightPx ?? HAPPIER_MODAL_HEADER_METRICS.question.closeInsetPx }}>
            {close}
          </View>
        ) : null}
        {props.leading ? (
          // A phone chevron uses its own optical inset; its ink aligns with the body's gutter.
          <View testID={`${testID}-leading-slot`} style={{ position: 'absolute', top: phone?.closeTopPx ?? HAPPIER_MODAL_HEADER_METRICS.question.closeInsetPx, left: phone?.backLeftPx ?? HAPPIER_MODAL_HEADER_METRICS.question.closeInsetPx }}>
            {props.leading}
          </View>
        ) : null}
      </View>
    );
  }
  if (props.compact === true && props.leadingPlacement === 'above' && props.leading && hasTitle) {
    return (
      <View
        testID={testID}
        {...{ dataSet: surfaceBinding.dataSet }}
        style={[
          {
            paddingHorizontal: space.s16,
            paddingTop: space.s2,
            paddingBottom: space.s10,
            gap: space.s2,
          },
          props.style,
          surfaceBinding.style,
        ]}
      >
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: space.s12,
          }}
        >
          <View style={{ flex: 1, minWidth: 0 }}>{props.leading}</View>
          {hasActions || close !== null ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.s10 }}>
              {props.actions}
              {close}
            </View>
          ) : null}
        </View>
        <View style={{ gap: space.s2 }}>
          {title}
          {subtitle}
        </View>
      </View>
    );
  }
  const leadingWrap = {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    minWidth: 0,
    gap: props.subtitle != null && props.subtitle !== false && props.leadingPlacement !== 'above' ? space.s8 : space.s10,
  } as const;
  const titleWrap = { flex: 1, minWidth: 0, gap: space.s2 } as const;
  // An identity mark sits on the title line; the title and subtitle are one tight pair on the title's text
  // edge beside it (standing decision 5), and the mark and controls centre on the title's own line.
  const markedSubtitle = Boolean(props.leading) && subtitle !== null && props.leadingPlacement !== 'above';
  const titleLine = { minHeight: titleLineHeight, justifyContent: 'center' } as const;

  if (
    resolveHappierModalHeaderLayout({
      compact: props.compact === true,
      hasTitle,
      hasActions: hasActions && !iconActions,
    }) === 'stacked'
  ) {
    return (
      <View
        testID={testID}
        {...{ dataSet: surfaceBinding.dataSet }}
        style={[
          {
            paddingHorizontal: space.s16,
            paddingTop: HAPPIER_MODAL_HEADER_METRICS.textTopInsetPx,
            paddingBottom: space.s10,
            gap: space.s8,
          },
          props.style,
          surfaceBinding.style,
        ]}
      >
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'flex-start',
            gap: space.s12,
          }}
        >
          <View style={markedSubtitle ? [leadingWrap, { alignItems: 'flex-start' }] : leadingWrap}>
            {markedSubtitle ? <View style={titleLine}>{props.leading}</View> : props.leading}
            <View style={titleWrap}>
              {title}
              {markedSubtitle ? subtitle : null}
            </View>
          </View>
          {markedSubtitle && close !== null ? <View style={titleLine}>{close}</View> : close}
        </View>
        {markedSubtitle ? null : subtitle}
        <View
          testID={`${testID}-actions-row`}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: space.s10,
            minWidth: 0,
          }}
        >
          {/* One line: a long chip gives way (truncates) rather than pushing a lone icon action onto a row of its own. */}
          {props.actions}
        </View>
      </View>
    );
  }

  if (markedSubtitle) {
    return (
      <View
        testID={testID}
        {...{ dataSet: surfaceBinding.dataSet }}
        style={[
          {
            paddingHorizontal: space.s16,
            paddingTop: HAPPIER_MODAL_HEADER_METRICS.textTopInsetPx,
            paddingBottom: space.s10,
            flexDirection: 'row',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: space.s12,
          },
          props.style,
          surfaceBinding.style,
        ]}
      >
        <View style={[leadingWrap, { alignItems: 'flex-start' }]}>
          <View style={titleLine}>{props.leading}</View>
          <View style={titleWrap}>
            {title}
            {subtitle}
          </View>
        </View>
        {hasActions || close !== null ? (
          <View style={[titleLine, { flexDirection: 'row', alignItems: 'center', gap: space.s10 }]}>
            {props.actions}
            {close}
          </View>
        ) : null}
      </View>
    );
  }

  // A sentence under the title beside wide actions (a machine chip) was squeezed into a narrow column, so
  // with actions the title line keeps the row and the subtitle spans the card beneath it.
  if (subtitle !== null && hasActions && !props.leading) {
    return (
      <View
        testID={testID}
        {...{ dataSet: surfaceBinding.dataSet }}
        style={[
          {
            paddingHorizontal: space.s16,
            paddingTop: HAPPIER_MODAL_HEADER_METRICS.textTopInsetPx,
            paddingBottom: space.s10,
            gap: space.s2,
          },
          props.style,
          surfaceBinding.style,
        ]}
      >
        {/* The title keeps its one line; a long chip beside it gives way (truncates) instead of wrapping the title.
            Icon actions can't truncate: they centre on the title's first line and the title wraps beside them. */}
        <View style={{ flexDirection: 'row', alignItems: iconActions ? 'flex-start' : 'center', justifyContent: 'space-between', gap: space.s12 }}>
          <View style={[iconActions ? { flex: 1, minWidth: 0 } : { flexGrow: 1, flexShrink: 0, maxWidth: '100%', gap: space.s2 }, titleLine]}>{title}</View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.s10, ...(iconActions ? { height: titleLineHeight, flexShrink: 0 } : { flexShrink: 1, minWidth: 0 }) }}>
            {props.actions}
            {close}
          </View>
        </View>
        {subtitle}
      </View>
    );
  }

  return (
    <View
      testID={testID}
        {...{ dataSet: surfaceBinding.dataSet }}
      style={[
        {
          minHeight: HAPPIER_MODAL_HEADER_METRICS.minHeightPx,
          paddingHorizontal: space.s16,
          paddingVertical: space.s10,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: space.s12,
        },
        subtitle !== null
          ? {
              alignItems: 'flex-start',
              paddingTop: HAPPIER_MODAL_HEADER_METRICS.textTopInsetPx,
            }
          : null,
        props.style,
        surfaceBinding.style,
      ]}
    >
      <View style={leadingWrap}>
        {props.leading}
        <View style={titleWrap}>
          {title}
          {subtitle}
        </View>
      </View>
      {hasActions || close !== null ? (
        <View
          style={{ flexDirection: 'row', alignItems: 'center', gap: space.s10 }}
        >
          {props.actions}
          {close}
        </View>
      ) : null}
    </View>
  );
}
