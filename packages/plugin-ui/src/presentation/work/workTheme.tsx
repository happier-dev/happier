import { useMemo, type ComponentType, type ReactNode } from 'react';

import {
  resolveHappierUiPalette,
  useOptionalHappierUiPalette,
  useOptionalHappierUiTheme,
  useOptionalHappierUiTypography,
} from '../../environment/context.js';
import type { HappierUiPalette, HappierUiTheme } from '../../environment/types.js';
import { HAPPIER_PAGE_TEXT, resolveHappierTextStepStyle, type HappierPageTextStep } from '../layout/pageText.js';
import { HAPPIER_PAGE_METRICS } from '../layout/pageMetrics.js';
import { HAPPIER_COLLECTION_LIST_METRICS } from '../collection/CollectionList.js';
import type { HappierStyleProp } from '../portableTypes.js';
import { HappierInlineCode, renderHappierInlineCodeText } from '../text/InlineCode.js';
import { HappierText } from '../text/Text.js';
import { HAPPIER_TYPE_SCALE } from '../text/typeScale.js';
import { softenHappierWorkColor, type HappierWorkStateColors, type HappierWorkStatusColors } from './workStatus.js';

/**
 * What the Work primitives (`HappierWorkSection`, `HappierWorkRowShell`, `HappierWorkSummary`,
 * `HappierWorkMapView`) draw with: one explicit object, so Happier core passes its exact theme and a
 * plugin surface passes the theme it was mounted with.
 *
 * Happier core projects it from its own theme (exact roles: the state tints, the inset ground, the
 * pane hairline). {@link resolveHappierWorkTheme} derives the same roles from the public theme
 * snapshot for a plugin; a component given no theme resolves it from the mounted environment.
 */
export type HappierWorkColors = HappierWorkStatusColors & Readonly<{
  text: string;
  /** Counts, separators, times: the quietest ink. */
  mutedText: string;
  /** A node card's and a status badge's ground. */
  surface: string;
  /** An inset panel (a loop's frame). */
  inset: string;
  /** A node card's edge and every map connector. */
  border: string;
  /** The full-width hairline that opens a configuration section of a Work pane. */
  sectionRule: string;
  /** A row under the pointer, and a node's contact feedback. */
  hover: string;
  /** The open row or node. */
  selected: string;
  /** The keyboard focus ring. */
  focus: string;
}>;

export type HappierWorkTheme = Readonly<{
  /** The semantic snapshot: the section's loading skeleton reads it. */
  base: HappierUiTheme;
  /** Page-anatomy colours: a configuration section lays its rows on a flat page sheet. */
  palette: HappierUiPalette;
  colors: HappierWorkColors;
  spacing: Readonly<{ xsmall: number; small: number }>;
  /** `control`: a heading or lane row; `inset`: a compact frame; `card`: a node card or frame. */
  radii: Readonly<{ control: number; inset: number; card: number }>;
}>;

function snapshotState(color: string, surface: string, textForeground: string | undefined): HappierWorkStateColors {
  return { foreground: color, textForeground, border: color, background: softenHappierWorkColor(color, 0.1, surface) ?? surface };
}

/**
 * The Work theme from the public theme snapshot (and the page palette, when the host installed one).
 * The state tint is the snapshot's marker hue at a tenth.
 */
export function resolveHappierWorkTheme(
  base: HappierUiTheme,
  palette: HappierUiPalette = resolveHappierUiPalette(base),
): HappierWorkTheme {
  const colors = base.colors;
  return {
    base,
    palette,
    colors: {
      text: colors.text,
      secondaryText: colors.secondaryText,
      mutedText: colors.mutedText,
      surface: colors.surface,
      inset: colors.canvas,
      border: colors.divider,
      sectionRule: palette.rowDivider,
      hover: palette.navigationHover,
      selected: palette.navigationSelected,
      focus: colors.focus,
      attention: snapshotState(colors.attention, colors.surface, base.statusText?.attention),
      danger: snapshotState(colors.danger, colors.surface, base.statusText?.danger),
    },
    spacing: { xsmall: base.spacing.xsmall, small: base.spacing.small },
    radii: { control: base.radii.control, inset: base.radii.control, card: base.radii.panel },
  };
}

/** The explicit theme, or the one the mounted environment supplies. */
export function useHappierWorkTheme(explicit: HappierWorkTheme | undefined): HappierWorkTheme {
  const environmentTheme = useOptionalHappierUiTheme();
  const environmentPalette = useOptionalHappierUiPalette();
  return useMemo(() => {
    if (explicit) return explicit;
    if (!environmentTheme) {
      throw new Error(
        'Happier Work primitives need a theme: pass `theme` (Happier core) or render inside a mounted '
        + 'plugin surface, whose environment supplies one.',
      );
    }
    return resolveHappierWorkTheme(environmentTheme, environmentPalette ?? undefined);
  }, [explicit, environmentTheme, environmentPalette]);
}

/**
 * Geometry of a Work pane's one column, so the live list (Needs you, Working, …) and the
 * configuration sections under it share one left edge: the column's text edge (`pageTextInsetPx`), with
 * row fills on the column's gutter, as the sidebar's rows (owner 2026-12-01: one text edge).
 */
const contentInsetPx = HAPPIER_COLLECTION_LIST_METRICS.rowInset;
const rowRingPx = 1;
const rowPaddingPx = HAPPIER_PAGE_METRICS.pageTextInsetPx - contentInsetPx - rowRingPx;

export const HAPPIER_WORK_PANE_METRICS = Object.freeze({
  /** From the pane's edge to the column its rows sit in. */
  contentInsetPx,
  /** A Work row's transparent ring (its hover and selected fill keep a stable box). */
  rowRingPx,
  /** Inside a Work row's ring, to its mark and text. */
  rowPaddingPx,
  /** From the column's edge to a row's text: every row and sub-heading in the pane starts here. */
  rowInsetPx: rowRingPx + rowPaddingPx,
  /** From the column's edge to a row's title, past its mark in the column's glyph box and gap. */
  rowTitleInsetPx: rowRingPx + rowPaddingPx + HAPPIER_COLLECTION_LIST_METRICS.rowGlyphBox + HAPPIER_COLLECTION_LIST_METRICS.rowGlyphGap,
});

/** The text roles of the Work primitives. */
export type HappierWorkTextRole =
  | 'sectionTitle'
  | 'sectionCount'
  | 'pageSectionTitle'
  | 'pageSectionCount'
  | 'pageSectionDescription'
  | 'rowTitle'
  | 'rowLine'
  | 'rowState'
  | 'rowTime'
  | 'timelineWords'
  | 'timelineName'
  | 'timelineTime'
  | 'pageTimelineWords'
  | 'pageTimelineName'
  | 'pageTimelineTime'
  | 'timelineDetail'
  | 'pageRowTitle'
  | 'pageRowLine'
  | 'pageRowState'
  | 'pageRowTime'
  | 'cardHeadTitle'
  | 'cardHeadTitlePhone'
  | 'cardHeadLine'
  | 'cardTitle'
  | 'cardWord'
  | 'cardMeta'
  | 'cardFact'
  | 'standsTitle'
  | 'standsRowTitle'
  | 'standsDetail'
  | 'standsNote'
  | 'backName'
  | 'backFact'
  | 'backSay'
  | 'backMore'
  | 'backTitle'
  | 'backWords'
  | 'backAddress'
  | 'mapLabel'
  | 'mapLabelCompact'
  | 'mapHeading'
  | 'mapHeadingCompact'
  | 'mapGroupHeading'
  | 'mapDetail'
  | 'mapDetailCompact'
  | 'mapLane'
  | 'mapOrdinal'
  | 'mapSpineLane'
  | 'mapSpineAlternative'
  | 'mapSpineCaption';

export type HappierWorkTextStep = HappierPageTextStep & Readonly<{ tabular?: boolean }>;

/** Each role's step at normal text scale; `strong` draws a role in its semi-bold face. */
export const HAPPIER_WORK_TEXT: Readonly<Record<HappierWorkTextRole, HappierWorkTextStep>> = Object.freeze({
  // A live-list group: a compact sentence-case title with a quiet tabular count beside it.
  sectionTitle: { weight: 'semiBold', fontSize: 12.5, lineHeight: 16 },
  sectionCount: { weight: 'regular', fontSize: 12, lineHeight: 16, tabular: true },
  // A configuration section of the pane: the page section title step and its quiet count.
  pageSectionTitle: HAPPIER_PAGE_TEXT.sectionTitle,
  pageSectionCount: { ...HAPPIER_PAGE_TEXT.sectionDescription, tabular: true },
  pageSectionDescription: HAPPIER_PAGE_TEXT.sectionDescription,
  rowTitle: { weight: 'regular', fontSize: 13, lineHeight: 18 },
  rowLine: { weight: 'regular', fontSize: 12, lineHeight: 16 },
  rowState: { weight: 'regular', fontSize: 12, lineHeight: 18 },
  rowTime: { weight: 'regular', fontSize: 11.5, lineHeight: 18, tabular: true },
  // The Timeline (agents-at-work lab, story 12 `.tlr`): names a step over the sentence around them.
  timelineWords: { weight: 'regular', fontSize: HAPPIER_TYPE_SCALE.body.fontSize, lineHeight: 20 },
  timelineName: { weight: 'medium', fontSize: HAPPIER_TYPE_SCALE.body.fontSize, lineHeight: 20 },
  timelineTime: { weight: 'regular', fontSize: HAPPIER_TYPE_SCALE.meta.fontSize, lineHeight: 20, tabular: true },
  timelineDetail: { weight: 'regular', fontSize: HAPPIER_TYPE_SCALE.body.fontSize, lineHeight: 18 },
  pageTimelineWords: { weight: 'regular', fontSize: HAPPIER_TYPE_SCALE.label.fontSize, lineHeight: 20 },
  pageTimelineName: { weight: 'medium', fontSize: HAPPIER_TYPE_SCALE.label.fontSize, lineHeight: 20 },
  pageTimelineTime: { weight: 'regular', fontSize: HAPPIER_TYPE_SCALE.body.fontSize, lineHeight: 20, tabular: true },
  // A Work row on a page of its own (the Inbox; lab `inbox-I1` `.uwr-ib-row`): the page row's steps, so
  // its rows read at the same scale as the page header and section titles around them.
  // Existing steps only (no new sizes): the page row's title and description, and the card's tabular meta.
  pageRowTitle: { weight: 'regular', fontSize: HAPPIER_PAGE_TEXT.rowTitle.fontSize, lineHeight: HAPPIER_PAGE_TEXT.rowTitle.lineHeight },
  pageRowLine: { weight: 'regular', fontSize: HAPPIER_PAGE_TEXT.rowDescription.fontSize, lineHeight: HAPPIER_PAGE_TEXT.rowDescription.lineHeight },
  pageRowState: { weight: 'regular', fontSize: HAPPIER_PAGE_TEXT.rowDescription.fontSize, lineHeight: HAPPIER_PAGE_TEXT.rowDescription.lineHeight },
  pageRowTime: { weight: 'regular', fontSize: 12, lineHeight: 18, tabular: true },
  // The head of a card that holds a picture (agents-at-work lab, story 9 `.en9n`): its title, a step lower on a phone, and its sentence.
  cardHeadTitle: { weight: 'semiBold', fontSize: 17, lineHeight: 23, letterSpacing: -0.17 },
  cardHeadTitlePhone: { weight: 'semiBold', fontSize: 16, lineHeight: 21, letterSpacing: -0.16 },
  cardHeadLine: { ...HAPPIER_TYPE_SCALE.body, lineHeight: 20 },
  // A Work update card (lab `.uws-card`): its head reads as one line — title, state word, kind and age.
  cardTitle: { weight: 'semiBold', fontSize: 13.5, lineHeight: 18 },
  cardWord: { weight: 'regular', fontSize: 12.5, lineHeight: 18 },
  cardMeta: { weight: 'regular', fontSize: 12, lineHeight: 18, tabular: true },
  cardFact: { weight: 'regular', fontSize: 12, lineHeight: 16, tabular: true },
  // Where a thing stands (agents-at-work lab, story 10 `.cm-st`): a step's name, below each other one size up, and who, where or when.
  standsTitle: { ...HAPPIER_TYPE_SCALE.body, weight: 'medium', lineHeight: 17 },
  standsRowTitle: { ...HAPPIER_TYPE_SCALE.label, weight: 'medium', lineHeight: 17 },
  standsDetail: { ...HAPPIER_TYPE_SCALE.meta, lineHeight: 15 },
  standsNote: { ...HAPPIER_TYPE_SCALE.meta, weight: 'medium', lineHeight: 15 },
  // What came back (the same story, `.cm-bk`): the sentence for the person leads at title size.
  backName: { ...HAPPIER_TYPE_SCALE.body, weight: 'medium' },
  backFact: { ...HAPPIER_TYPE_SCALE.body, tabular: true },
  backSay: HAPPIER_TYPE_SCALE.title,
  backMore: HAPPIER_TYPE_SCALE.reading,
  backTitle: HAPPIER_TYPE_SCALE.heading,
  backWords: HAPPIER_TYPE_SCALE.reading,
  backAddress: { ...HAPPIER_TYPE_SCALE.micro, lineHeight: 24 },
  mapLabel: { weight: 'semiBold', fontSize: HAPPIER_TYPE_SCALE.body.fontSize, lineHeight: HAPPIER_TYPE_SCALE.body.lineHeight },
  // A small map's step names read as words, not headings (lab `.wm.sm .wm-c .t`, DESIGN-9 P5).
  mapLabelCompact: { weight: 'medium', fontSize: 12, lineHeight: 16 },
  mapHeading: { weight: 'semiBold', fontSize: 13, lineHeight: 18 },
  mapHeadingCompact: { weight: 'semiBold', fontSize: 12, lineHeight: 16 },
  // A phase on a graph names what it holds, so it reads as a heading over the cards inside it (lab `13-2-job-flow`).
  mapGroupHeading: HAPPIER_TYPE_SCALE.heading,
  // A node's quiet fact after its name ("· 2 lanes"), on the name's line (lab `.wm-forkhd .tx`).
  mapDetail: { weight: 'regular', fontSize: 13, lineHeight: 18 },
  mapDetailCompact: { weight: 'regular', fontSize: 12, lineHeight: 16 },
  mapLane: { weight: 'regular', fontSize: 12, lineHeight: 16 },
  // A step's number before its name.
  mapOrdinal: { ...HAPPIER_TYPE_SCALE.body, weight: 'medium', tabular: true },
  // The editable Canvas's words beside its lines (lab `.wc-lbl`, `.wc-after`): a side-by-side lane's name, a
  // condition's alternative and "Side by side", and what runs after the run.
  mapSpineLane: { ...HAPPIER_TYPE_SCALE.micro, weight: 'semiBold' },
  mapSpineAlternative: { ...HAPPIER_TYPE_SCALE.micro, weight: 'medium' },
  mapSpineCaption: { ...HAPPIER_TYPE_SCALE.micro, weight: 'semiBold', lineHeight: 18 },
});

export type HappierWorkTextProps = Readonly<{
  role: HappierWorkTextRole;
  /** The role in its semi-bold face (a word in a state tone, an open lane, a row that needs you). */
  strong?: boolean;
  /** Colour and layout; the role owns size, line height and face. */
  style?: HappierStyleProp;
  numberOfLines?: number;
  accessibilityRole?: 'header';
  testID?: string;
  children?: ReactNode;
}>;

/**
 * The host primitives the Work primitives draw text and live activity with. Happier core passes its
 * own text owner (its font family and the user's font scale) and activity spinner; omitted, a mounted
 * plugin surface draws through `HappierText` and its environment.
 */
export type HappierWorkHost = Readonly<{
  Text: ComponentType<HappierWorkTextProps>;
  /** The host's inline code chip, for code words in a title; omitted, the environment's. */
  InlineCode?: ComponentType<Readonly<{ inTitle?: boolean; fontSizePx?: number; children: ReactNode }>>;
  /** The scale the host's `Text` draws roles at (the user's text size); omitted, the environment's. */
  textScale?: number;
}>;

/** The step a role draws with, in its strong face when asked. */
export function resolveHappierWorkTextStep(role: HappierWorkTextRole, strong?: boolean): HappierWorkTextStep {
  const step = HAPPIER_WORK_TEXT[role];
  return strong === true && step.weight !== 'semiBold' && step.weight !== 'bold' ? { ...step, weight: 'semiBold' } : step;
}

function EnvironmentWorkText(props: HappierWorkTextProps) {
  const typography = useOptionalHappierUiTypography();
  const step = resolveHappierWorkTextStep(props.role, props.strong);
  return (
    <HappierText
      tabularNumbers={step.tabular === true}
      // In `style` (not `baseStyle`) so the environment's text scale applies to the role's metrics.
      style={[resolveHappierTextStepStyle(step, typography), props.style]}
      {...(props.numberOfLines === undefined ? {} : { numberOfLines: props.numberOfLines })}
      {...(props.accessibilityRole === undefined ? {} : { accessibilityRole: props.accessibilityRole })}
      {...(props.testID === undefined ? {} : { testID: props.testID })}
    >
      {props.children}
    </HappierText>
  );
}

const ENVIRONMENT_WORK_HOST: HappierWorkHost = Object.freeze({ Text: EnvironmentWorkText });

/** The explicit host, or the environment-driven one a plugin surface uses. */
export function resolveHappierWorkHost(host: HappierWorkHost | undefined): HappierWorkHost {
  return host ?? ENVIRONMENT_WORK_HOST;
}

/**
 * A finding's title, or a sentence like it, as its Text's children: the words between backticks are code, drawn by the
 * host's chip. In a line set in another role than a title, `role` keeps the code at that line's own size.
 */
export function renderHappierWorkTitle(title: string, host: HappierWorkHost | undefined, role?: HappierWorkTextRole): ReactNode {
  const InlineCode = host?.InlineCode ?? HappierInlineCode;
  return renderHappierInlineCodeText(title, (code) => <InlineCode inTitle fontSizePx={role && HAPPIER_WORK_TEXT[role].fontSize}>{code}</InlineCode>);
}
