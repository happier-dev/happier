import * as React from 'react';
import type { StyleProp, TextStyle } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import {
  HappierApprovalPromptChrome,
  resolveHappierWorkStatusGlyphColor,
  type HappierApprovalPromptChromeProps,
  type HappierApprovalPromptTextRender,
} from '@happier-dev/plugin-ui/presentation';

import { readPluginUiHostTypography } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Icon } from '@/components/ui/icons/Icon';
import type { IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { projectWorkColors } from '@/components/work/status/workStatusTreatment';
import { ScrollEdgeFades } from '@/components/ui/scroll/ScrollEdgeFades';

const renderText: HappierApprovalPromptTextRender = (input) => (
  <Text style={input.style as StyleProp<TextStyle>} numberOfLines={input.numberOfLines}>{input.text}</Text>
);

/** The title with a quieter detail on the same line. */
const renderTextWithTitleDetail = (detail: string, color: string): HappierApprovalPromptTextRender => (input) => input.role !== 'title' ? renderText(input) : (
  <Text style={input.style as StyleProp<TextStyle>} numberOfLines={input.numberOfLines}>
    {input.text}<Text variant="body" style={{ color }}>{`  ${detail}`}</Text>
  </Text>
);

/**
 * A room several approval cards share (the composer's attention tray). Each card reports the height it would
 * take; `boundFor` gives it its part of the room. Bounded, a card's facts scroll and its decision stays
 * pinned, so Approve and Reject never need a scroll to reach.
 */
export type ApprovalPromptRoom = Readonly<{
  boundFor: (cardId: string) => number;
  report: (cardId: string, heights: ApprovalPromptCardHeights | null) => void;
  /** The card's facts window while an input in it has the focus, so the room can scroll to it; `null` after. */
  focusFacts?: (cardId: string, window: ApprovalPromptFactsWindow | null) => void;
}>;
export type ApprovalPromptFactsWindow = NonNullable<Parameters<NonNullable<HappierApprovalPromptChromeProps['onFocusedFacts']>>[0]>;
/**
 * `comfortable` (the minimum when omitted): what the room gives a card when it can grow to it. `floor` (the minimum
 * when omitted): its head and decision, which it never gives up; below its minimum its kept first fact scrolls.
 */
export type ApprovalPromptCardHeights = Readonly<{ natural: number; minimum: number; comfortable?: number; floor?: number }>;
export const ApprovalPromptRoomContext = React.createContext<ApprovalPromptRoom | null>(null);

/**
 * Shares `available` height between measured cards. Every card first gets its minimum (head and decision);
 * the room left goes to the cards with the fewest hidden facts first, so a short request shows whole and the
 * long one scrolls its facts. What no card can use stays unspent. When even the minimums do not fit, the
 * decisions cannot all be in view, so cutting facts would buy nothing: each card takes what the tray can show
 * and the tray scrolls between them.
 */
export function shareApprovalPromptRoom(available: number,
  heights: ReadonlyMap<string, ApprovalPromptCardHeights>): Map<string, number> {
  const bounds = new Map<string, number>();
  let spare = available;
  for (const [, card] of heights) spare -= card.minimum;
  if (spare < 0) {
    // The minimums keep each first fact in view; when they do not fit but every head and decision does, the
    // decisions come first: each card keeps its floor, the room left goes to the cards that need least first,
    // and a long first fact scrolls inside its card (J12: a Team defaults request put its buttons below the tray).
    let floors = available;
    for (const [, card] of heights) floors -= card.floor ?? card.minimum;
    if (floors >= 0) {
      const byNeed = [...heights].sort(([, a], [, b]) => (a.minimum - (a.floor ?? a.minimum)) - (b.minimum - (b.floor ?? b.minimum)));
      byNeed.forEach(([cardId, card], index) => {
        const floor = card.floor ?? card.minimum;
        const give = Math.floor(Math.min(card.minimum - floor, floors / (byNeed.length - index)));
        bounds.set(cardId, floor + give);
        floors -= give;
      });
      return bounds;
    }
  }
  for (const [cardId, card] of heights) {
    bounds.set(cardId, spare <= 0 ? Math.max(card.minimum, Math.min(card.natural, available)) : card.minimum);
  }
  if (spare <= 0) return bounds;
  const byExtra = [...heights].sort(([, a], [, b]) => (a.natural - a.minimum) - (b.natural - b.minimum));
  byExtra.forEach(([cardId, card], index) => {
    const fair = Math.max(0, spare) / (byExtra.length - index);
    const give = Math.floor(Math.min(card.natural - card.minimum, fair));
    bounds.set(cardId, card.minimum + give);
    spare -= give;
  });
  return bounds;
}

/**
 * How tall the tray of shared approval cards may be. It keeps its usual share of the composer, but grows to hold
 * every shown card's head and decision whole (`decisionsPx`, their comfortable heights), so no action of the
 * decision sits under the input (R144-A: a 70 px command rule put Stop under the composer at 390). It never
 * grows past the room the rest of the composer leaves (`ceilingPx`); past that the tray scrolls. Until the cards
 * and the composer are measured it keeps its share.
 */
export function resolveApprovalPromptTrayMaxHeight(input: Readonly<{
  preferredPx: number; decisionsPx: number | null; ceilingPx: number | null;
}>): number {
  if (input.decisionsPx === null || input.ceilingPx === null) return input.preferredPx;
  return Math.max(input.preferredPx, Math.min(input.decisionsPx, input.ceilingPx));
}

/**
 * The one anatomy of an in-transcript request for the person's decision: a shield, what is asked and
 * by whom, the exact facts it decides, then the decision. Every approval prompt card (Session permissions,
 * Action approvals, Session Action confirmations, Project setup consent) draws through this chrome; each owns only its
 * facts and its decision path.
 */
export const ApprovalPromptChrome = React.memo(function ApprovalPromptChrome(
  props: Readonly<{
    testID: string;
    title: string;
    /** Quiet words after the title, on its line (what a customer asked). */
    titleDetail?: string | null;
    /** Drawn in place of `icon`: a mark that isn't one of the App's glyphs. */
    mark?: React.ReactElement;
    /** One quiet line under the title (the request summary, who asked). */
    subtitle?: string | null;
    /**
     * `attention` (a request the person did not start): the shared needs-you ring and tint, and the glyph in its ink.
     * `danger` (an approved request whose effect failed): the same, in the trouble hue.
     */
    tone?: 'neutral' | 'attention' | 'danger';
    titleNumberOfLines?: number;
    subtitleNumberOfLines?: number;
    icon?: IconName;
    /** A compact control at the end of the header row (open the tool). */
    headerAccessory?: React.ReactNode;
    chrome?: 'card' | 'inline';
    /** Preserve a host body's own spacing when it meets the decision row. */
    bodyBottomInset?: number;
    accessibilityRole?: HappierApprovalPromptChromeProps['accessibilityRole'];
    /** The exact facts being decided; omitted when there are none. */
    children?: React.ReactNode;
    /** The decision row (or its settled outcome). */
    footer?: React.ReactNode;
    decisionContext?: HappierApprovalPromptChromeProps['decisionContext'];
  }>,
) {
  const { theme } = useUnistyles();
  const status = projectWorkColors(theme);
  const room = React.useContext(ApprovalPromptRoomContext);
  const cardId = React.useId();
  const report = room?.report;
  const focusFacts = room?.focusFacts;
  const onMeasure = React.useCallback((heights: ApprovalPromptCardHeights) => report?.(cardId, heights), [cardId, report]);
  React.useEffect(() => () => report?.(cardId, null), [cardId, report]);
  const onFocusedFacts = React.useCallback((window: ApprovalPromptFactsWindow | null) => focusFacts?.(cardId, window), [cardId, focusFacts]);
  React.useEffect(() => () => focusFacts?.(cardId, null), [cardId, focusFacts]);
  // Facts hidden by the card's bound fade into the card's own fill, or, for an inline prompt (only the composer's
  // attention tray bounds one), into the tray it sits on; never a hard cut, as deep as the shared chrome says.
  const detailColor = theme.colors.text.secondary;
  const titleText = React.useMemo(() => props.titleDetail ? renderTextWithTitleDetail(props.titleDetail, detailColor) : renderText, [detailColor, props.titleDetail]);
  const traySurface = theme.colors.surface.tray;
  const renderFactsEdgeFade = React.useCallback((edges: Readonly<{ top: boolean; bottom: boolean }>, fill: string | null, depth: number) => (
    <ScrollEdgeFades color={fill ?? traySurface} size={depth} edges={edges} />
  ), [traySurface]);
  return (
    <HappierApprovalPromptChrome
      {...props}
      maxHeight={room ? room.boundFor(cardId) : undefined}
      onMeasure={room ? onMeasure : undefined}
      onFocusedFacts={focusFacts ? onFocusedFacts : undefined}
      renderFactsEdgeFade={renderFactsEdgeFade}
      cardRadius={theme.parts.approvalCard.radius}
      spacing={{ small: theme.space.s8, medium: theme.space.s12 }}
      typography={readPluginUiHostTypography()}
      renderText={titleText}
      colors={{
        border: theme.colors.border.default,
        surface: theme.colors.surface.elevated,
        title: theme.colors.text.primary,
        subtitle: theme.colors.text.secondary,
        status,
      }}
      icon={props.mark ?? <Icon name={props.icon ?? 'shield-check'} size={16}
        color={props.tone === 'attention' || props.tone === 'danger'
          ? resolveHappierWorkStatusGlyphColor(props.tone, status)
          : theme.colors.state.neutral.foreground} />}
    />
  );
});
