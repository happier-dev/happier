import { Platform, View } from 'react-native';

import { useWidgetPresentation } from '../../components/WidgetPresentation.js';

import {
  useOptionalHappierUiTextScale,
  useOptionalHappierUiTypography,
} from '../../environment/context.js';
import type { HappierUiTheme } from '../../environment/types.js';
import { HAPPIER_SPACE_STEPS } from '../../environment/spacing.js';
import { HappierSkeletonTitle } from '../feedback/Skeleton.js';
import { HappierStatusDot } from '../status/StatusDot.js';
import { HappierText } from '../text/Text.js';
import { resolveHappierTypeRoleStyle } from '../text/typeRole.js';
import {
  resolveHappierTypeScale,
  type HappierTypeRole,
} from '../text/typeScale.js';
import { isHappierWidgetFrameSourceShown, resolveHappierWidgetSummaryGeometry } from './WidgetFrame.js';

/** The figure's role: the card's one anchor. The unit beside it and the sentence under it step down to label and body. */
const FIGURE_ROLE = 'display' satisfies HappierTypeRole;
const UNIT_ROLE = 'label' satisfies HappierTypeRole;
const SENTENCE_ROLE = 'body' satisfies HappierTypeRole;
/** Between the figure's line and the sentence: the sentence reads as the figure's own line, not a new block. */
const SENTENCE_GAP_PX = HAPPIER_SPACE_STEPS.s2;
/** A representative figure, undrawn: the pending bar's room, so the answer lands in the same width. */
const PENDING_FIGURE = '00.0';

export type HappierWidgetSummaryProps = Readonly<{
  theme: HappierUiTheme;
  /** The one number the card is about, already formatted ("11 of 12", "3"). */
  figure: string;
  /** What the figure counts, read with it ("checks passing"). */
  unit?: string;
  /** Measured inline room when the summary is in a subcolumn of the frame body. */
  widthPx?: number | undefined;
  /**
   * The unit takes a line of its own, or two, when it does not fit beside the figure, instead of an ellipsis. Only for a
   * body that measures its summary: the summary's reserved height does not know the words.
   */
  unitWraps?: boolean;
  /** One sentence: the state that needs the person, or the quiet fact behind the figure. */
  sentence?: string;
  /** The sentence takes a second line instead of an ellipsis: a short card's words beside its picture. */
  sentenceWraps?: boolean;
  /** The sentence stands on the figure's line, for a short card with the width for both. */
  sentenceBeside?: boolean;
  /** A quiet closing word at the end of the figure's line: what a short card has no row left for ("7 more"). */
  aside?: string;
  /** The sentence speaks: a dot in the state's colour; its words stay quiet. */
  tone?: 'warning' | 'danger';
  /** The first line under the hairline: a Collection row's title by default. */
  firstBodyLine?: HappierTypeRole;
  /** Leading air the first row already draws above its title. */
  firstBodyInsetPx?: number;
  /** Absent rows (an empty or single-figure card): no hairline. */
  hairline?: boolean;
  /**
   * Still being read: the figure's and the sentence's lines stand as quiet bars at their own heights, so the answer
   * lands in place. `figure` is then the spoken label ("Loading"); unit and sentence are not drawn.
   */
  pending?: boolean;
  testID?: string;
}>;

type WidgetSummaryLayoutInput = Readonly<{
  unit?: boolean;
  sentence: boolean;
  pending?: boolean;
  widthPx?: number | undefined;
  hairline?: boolean;
  firstBodyLine?: HappierTypeRole;
  firstBodyInsetPx?: number;
  textScale?: number;
}>;

type WidgetSummaryContentInput = Pick<WidgetSummaryLayoutInput, 'unit' | 'sentence' | 'pending' | 'widthPx' | 'textScale'>;

function resolveWidgetSummaryContent(input: WidgetSummaryContentInput) {
  const scale = input.textScale ?? 1;
  // Use the frame's narrow reading width in text-relative pixels. Explicit lines keep fit and layout
  // in agreement without making a localized string or a health result change the row budget later.
  const textWidth = input.widthPx === undefined ? null : input.widthPx / scale;
  const unitStacked = input.unit === true && !input.pending && !isHappierWidgetFrameSourceShown(textWidth);
  const hasSentence = input.sentence || input.pending;
  const figureLineHeight = resolveHappierTypeScale(FIGURE_ROLE, Platform.OS).lineHeight * scale;
  const unitHeight = unitStacked ? resolveHappierTypeScale(UNIT_ROLE, Platform.OS).lineHeight * scale : 0;
  const sentenceLineHeight = resolveHappierTypeScale(SENTENCE_ROLE, Platform.OS).lineHeight * scale;
  const heightPx = figureLineHeight + unitHeight + (hasSentence ? SENTENCE_GAP_PX + sentenceLineHeight : 0);
  const lastLine: HappierTypeRole = hasSentence ? SENTENCE_ROLE : unitStacked ? UNIT_ROLE : FIGURE_ROLE;
  return { heightPx, lastLine, unitStacked, figureLineHeight, sentenceLineHeight };
}

/** Lends the summary's content height and final ink line to a frame that draws the rule itself. */
export function resolveHappierWidgetSummaryContentGeometry(input: WidgetSummaryContentInput) {
  const { heightPx, lastLine } = resolveWidgetSummaryContent(input);
  return { heightPx, lastLine };
}

function resolveWidgetSummaryLayout(input: WidgetSummaryLayoutInput) {
  const { heightPx, lastLine, unitStacked, figureLineHeight, sentenceLineHeight } = resolveWidgetSummaryContent(input);
  const geometry = resolveHappierWidgetSummaryGeometry({
    content: null,
    heightPx,
    lastLine,
    firstBodyLine: input.firstBodyLine ?? UNIT_ROLE,
    ...(input.firstBodyInsetPx === undefined ? {} : { firstBodyInsetPx: input.firstBodyInsetPx }),
    ...(input.hairline === false ? { hairline: false as const } : {}),
  }, Platform.OS, input.textScale ?? 1);
  return { unitStacked, figureLineHeight, sentenceLineHeight, geometry };
}

/** The summary's laid-out height, hairline and both ink gaps included, so a body fits its rows under it. */
export function resolveHappierWidgetSummaryHeightPx(input: WidgetSummaryLayoutInput): number {
  return resolveWidgetSummaryLayout(input).geometry.height;
}

/**
 * A widget's summary (Home widgets r5): one figure and its unit, one sentence, and the hairline over the rows,
 * 16 above and 16 below measured on ink (the sentence's baseline to the line, the line to the first row's caps).
 * Core and plugin bodies draw it as their first block, so every card leads the same way.
 */
export function HappierWidgetSummary(props: HappierWidgetSummaryProps) {
  const typography = useOptionalHappierUiTypography();
  const textScale = useOptionalHappierUiTextScale() ?? 1;
  const bodyWidthPx = useWidgetPresentation()?.geometry?.width;
  const layout = resolveWidgetSummaryLayout({
    unit: Boolean(props.unit),
    sentence: Boolean(props.sentence) && !props.sentenceBeside,
    pending: props.pending === true,
    widthPx: props.widthPx ?? bodyWidthPx,
    textScale,
    ...(props.hairline === undefined ? {} : { hairline: props.hairline }),
    ...(props.firstBodyLine === undefined ? {} : { firstBodyLine: props.firstBodyLine }),
    ...(props.firstBodyInsetPx === undefined ? {} : { firstBodyInsetPx: props.firstBodyInsetPx }),
  });
  const colors = props.theme.colors;
  const figureStyle = {
    ...resolveHappierTypeRoleStyle(
      FIGURE_ROLE,
      props.theme,
      typography,
      'semiBold',
    ),
    color: colors.text,
  };
  const unitStyle = {
    ...resolveHappierTypeRoleStyle(
      UNIT_ROLE,
      props.theme,
      typography,
      'medium',
    ),
    color: colors.text,
  };
  const sentenceStyle = {
    ...resolveHappierTypeRoleStyle(SENTENCE_ROLE, props.theme, typography),
    color: colors.secondaryText,
  };
  const toneColor = props.tone ? colors[props.tone] : null;
  const reading = props.pending
    ? props.figure
    : [props.figure, props.unit, props.sentence].filter(Boolean).join(' ')
      + (props.aside ? `, ${props.aside}` : '');
  const { geometry } = layout;
  const hairline = props.hairline === false ? null : (
    <View
      style={{
        marginTop: geometry.above,
        marginBottom: geometry.below,
        height: geometry.rule,
        backgroundColor: colors.divider,
      }}
    />
  );
  if (props.pending) {
    return (
      <View testID={props.testID} style={{ minWidth: 0 }}>
        <View accessible accessibilityLabel={reading} aria-label={reading} aria-busy>
          <View style={{ position: 'relative', alignSelf: 'flex-start', maxWidth: '100%' }}>
            <HappierText style={{ ...figureStyle, opacity: 0 }} tabularNumbers numberOfLines={1}>{PENDING_FIGURE}</HappierText>
            <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, flexDirection: 'row' }}>
              <HappierSkeletonTitle theme={props.theme} line="whole"
                lineHeight={layout.figureLineHeight}
                {...(props.testID ? { testID: `${props.testID}.pending.figure` } : {})} />
            </View>
          </View>
          <View style={{ marginTop: SENTENCE_GAP_PX, flexDirection: 'row' }}>
            <HappierSkeletonTitle theme={props.theme} line="meta" lineHeight={layout.sentenceLineHeight}
              {...(props.testID ? { testID: `${props.testID}.pending.sentence` } : {})} />
          </View>
        </View>
        {hairline}
      </View>
    );
  }
  return (
    <View testID={props.testID} style={{ minWidth: 0 }}>
      <View accessible accessibilityLabel={reading} aria-label={reading}>
        <View style={layout.unitStacked ? undefined : {
          flexDirection: 'row',
          alignItems: 'baseline',
          columnGap: HAPPIER_SPACE_STEPS.s8,
          ...(props.unitWraps ? { flexWrap: 'wrap' as const } : {}),
        }}>
          {/* The figure is what the card is read for: beside it the unit is cut first. */}
          <HappierText style={{ ...figureStyle, flexShrink: 0, maxWidth: '100%', minWidth: 0 }} tabularNumbers numberOfLines={1}>
            {props.figure}
          </HappierText>
          {props.unit ? (
            <HappierText
              style={{ ...unitStyle, flexShrink: 1, minWidth: 0 }}
              numberOfLines={props.unitWraps ? 2 : 1}
            >
              {props.unit}
            </HappierText>
          ) : null}
          {props.sentence && props.sentenceBeside ? (
            <HappierText style={{ ...sentenceStyle, flexShrink: 1, minWidth: 0 }} numberOfLines={1}>
              {props.sentence}
            </HappierText>
          ) : null}
          {props.aside ? (
            <HappierText
              {...(props.testID ? { testID: `${props.testID}.aside` } : {})}
              style={{ ...sentenceStyle, flexShrink: 0, marginLeft: layout.unitStacked ? 0 : 'auto' }}
              numberOfLines={1}
            >
              {props.aside}
            </HappierText>
          ) : null}
        </View>
        {props.sentence && !props.sentenceBeside ? (
          <View
            style={{
              marginTop: SENTENCE_GAP_PX,
              flexDirection: 'row',
              alignItems: 'center',
              gap: HAPPIER_SPACE_STEPS.s6,
            }}
          >
            {toneColor ? <HappierStatusDot color={toneColor} /> : null}
            <HappierText
              style={{ ...sentenceStyle, flexShrink: 1 }}
              numberOfLines={props.sentenceWraps ? 2 : 1}
            >
              {props.sentence}
            </HappierText>
          </View>
        ) : null}
      </View>
      {hairline}
    </View>
  );
}
