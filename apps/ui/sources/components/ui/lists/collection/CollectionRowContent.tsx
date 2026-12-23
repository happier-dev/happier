import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HAPPIER_COLLECTION_ROW_METRICS,
  HappierCollectionRowContent,
  resolveHappierCollectionRowIdentityMetrics,
  resolveHappierCollectionRowLineMetrics,
  resolveHappierCollectionRowTitleMetrics,
  resolveHappierRowTextGrowth,
  useHappierHostFontScale,
  type HappierCollectionRowContentProps,
  type HappierCollectionRowDensity,
} from '@happier-dev/plugin-ui/presentation';

import { TitleText } from '@/components/ui/text/MiddleEllipsisText';
import { Text, type AppTextProps } from '@/components/ui/text/Text';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { IconLabelScaleProvider } from '@/components/ui/icons/iconLabelScale';
import { IconsBesideLabel } from '@/components/ui/icons/IconsBesideLabel';
import { Typography } from '@/constants/Typography';
import { useLocalSetting } from '@/sync/store/settingsReadHooks';
import { useIsTablet } from '@/utils/platform/responsive';
import { usePresentationWindowWidthAtLeast } from '@/utils/platform/useWindowWidth';
import { VIEWPORT_CLASS_MIN_EDGE_BREAKPOINTS_PX } from '@/utils/platform/viewportClass';
import { resolveNavigationSelectedFill } from '@/theme/raisedEdge';

export type { HappierCollectionRowDensity as CollectionRowDensity };

/**
 * Happier core's binding of the shared work-row content (`HappierCollectionRowContent`, the one geometry owner):
 * the plane's selected chip and hover fills, and core's text owner for the title and quiet lines. Sessions,
 * Runs, scheduled work and the Settings previews draw their rows through it.
 */
export function CollectionRowContent(
  props: Omit<HappierCollectionRowContentProps, 'fills' | 'separator'>,
): React.ReactElement {
  const { theme } = useUnistyles();
  const iconScale = resolveHappierRowTextGrowth(props.textScale, useHappierHostFontScale(props.textScale));
  // The column's own row fills: the plane's selected chip and `Item`'s hover, as every navigation row draws them.
  const selectedFill = resolveNavigationSelectedFill(theme.colors, theme.dark);
  const fills = React.useMemo(
    () => ({
      selected: selectedFill,
      hover: theme.colors.surface.hover,
      selectedRim: theme.colors.edge.selectedRowRim,
    }),
    [selectedFill, theme.colors.surface.hover, theme.colors.edge.selectedRowRim],
  );
  // The one list-row rule's ink; the row draws it only while its list says another row follows.
  const separator = React.useMemo(() => ({ color: theme.colors.border.divider }), [theme.colors.border.divider]);
  return (
    <HappierCollectionRowContent
      {...props}
      // The row grows its mark's column with the title; core's own icons in it read the same growth here.
      identity={props.identity == null ? props.identity : <IconLabelScaleProvider value={iconScale}>{props.identity}</IconLabelScaleProvider>}
      fills={fills}
      separator={separator}
    />
  );
}

/** Whether a compact row is drawn for a finger: a phone-width window, native or web. */
export function shouldUseTouchCompactRow(
  options: Readonly<{
    isTablet: boolean;
    platform: string;
    windowWidth?: number;
  }>,
): boolean {
  return (
    !options.isTablet &&
    (options.platform === 'ios' ||
      options.platform === 'android' ||
      (options.platform === 'web' &&
        options.windowWidth !== undefined &&
        options.windowWidth < VIEWPORT_CLASS_MIN_EDGE_BREAKPOINTS_PX.tabletMin))
  );
}

/** A compact row on a phone-width window is drawn at the readable touch size, whichever kind of row it is. */
export function useTouchCompactRow(compact: boolean): boolean {
  const isTablet = useIsTablet();
  const isAtLeastTabletWidth = usePresentationWindowWidthAtLeast(
    VIEWPORT_CLASS_MIN_EDGE_BREAKPOINTS_PX.tabletMin,
  );
  return (
    compact &&
    shouldUseTouchCompactRow({
      isTablet,
      platform: Platform.OS,
      windowWidth: isAtLeastTabletWidth ? VIEWPORT_CLASS_MIN_EDGE_BREAKPOINTS_PX.tabletMin : 0,
    })
  );
}

/**
 * The leading glyph of a one-line work row (a Session's agent, a Run, a Discussion or Review kind mark): the shared
 * compact identity's mark, touch-sized on a phone, so every kind in one list draws its mark at one size.
 */
export function useCompactRowIdentityMetrics() {
  return resolveHappierCollectionRowIdentityMetrics('compact', useTouchCompactRow(true));
}

export function useCompactRowMarkPx(): number {
  return useCompactRowIdentityMetrics().markSize;
}

const styles = StyleSheet.create((theme) => ({
  // The title hugs its text so its qualifiers (a server, a reminder, a lead's progress) sit right after it.
  title: {
    ...Typography.default(),
    flexShrink: 1,
    minWidth: 0,
    color: theme.colors.text.secondary,
  },
  // News (needs you, failed, finished unseen) is medium (lab `clstatus`); the open row is semi-bold, since its
  // chip alone is too faint to carry the state.
  medium: { ...Typography.default('medium') },
  semiBold: { ...Typography.default('semiBold') },
  line: { ...Typography.default(), color: theme.colors.text.secondary },
}));

type RowTextProps = AppTextProps &
  Readonly<{
    density: HappierCollectionRowDensity;
    touchCompact?: boolean;
    textScale?: number;
  }>;

/** A row's title at its density: one line, two while text is scaled up so a long name stays readable (or as the row asks). */
export function CollectionRowTitle({
  density,
  touchCompact,
  textScale,
  emphasis,
  color,
  style,
  numberOfLines,
  children,
  ...props
}: RowTextProps &
  Readonly<{ emphasis?: 'medium' | 'semiBold'; color?: string }>): React.ReactElement {
  const lines = numberOfLines ?? (textScale && textScale > 1.1 ? 2 : 1);
  const titleStyle = [
    styles.title,
    resolveHappierCollectionRowTitleMetrics(
      density,
      Platform.OS,
      touchCompact === true,
    ),
    emphasis ? styles[emphasis] : null,
    color ? { color } : null,
    style,
  ];
  return typeof children === 'string'
    ? <TitleText {...props} numberOfLines={lines} style={titleStyle}>{children}</TitleText>
    : <Text {...props} numberOfLines={lines} style={titleStyle}>{children}</Text>;
}

/** A row's quiet line (its context, a status word) at its density. */
export function CollectionRowLine({
  density,
  touchCompact,
  textScale,
  style,
  numberOfLines,
  ...props
}: RowTextProps): React.ReactElement {
  return (
    <Text
      {...props}
      numberOfLines={numberOfLines ?? (textScale && textScale > 1.1 ? 2 : 1)}
      style={[
        styles.line,
        resolveHappierCollectionRowLineMetrics(density, Platform.OS, touchCompact === true),
        style,
      ]}
    />
  );
}

/**
 * A title line's qualifiers as one group that yields to the name (the phone row rule, PHONE-ROWS-HUNT): the name
 * keeps line 1 and ends in one ellipsis, and a badge that no longer fits whole wraps out of this one-line group,
 * so it never stands as a stub beside a truncated name. Pure layout, nothing measured: the zero-width lead keeps
 * even the first badge from being forced onto the visible line. The row's accessible label still names them.
 */
export function CollectionRowBadges(props: Readonly<{ children: React.ReactNode }>): React.ReactElement {
  // One micro line at the reader's text size (web scales the micro role by the same setting).
  const scale = useLocalSetting('uiFontScale');
  const lineHeight = Number(Typography.variant('micro').lineHeight ?? 14) * (typeof scale === 'number' && scale > 0 ? scale : 1);
  return (
    <View style={[badgeStyles.group, { height: lineHeight }]}>
      {/* The lead holds the visible line's height, so a badge that wraps lands on the clipped second line. */}
      <View style={[badgeStyles.groupLead, { height: lineHeight }]} />
      {props.children}
    </View>
  );
}

/**
 * One quiet qualifier on a row's title line (lab `clctx` `.bdg`): where the work runs — its Project, branch or
 * Machine — in the tertiary micro role, with an optional glyph. It lives in `CollectionRowBadges`, which yields
 * it whole before the title gives up width, and ellipsizes inside its own short width.
 */
export function CollectionRowBadge(props: Readonly<{ icon?: IconName; label: string; testID?: string }>): React.ReactElement {
  const { theme } = useUnistyles();
  return (
    <View testID={props.testID} style={badgeStyles.badge}>
      {props.icon ? <IconsBesideLabel><Icon name={props.icon} size={11} color={theme.colors.text.tertiary} /></IconsBesideLabel> : null}
      <Text variant="micro" numberOfLines={1} style={badgeStyles.label}>{props.label}</Text>
    </View>
  );
}

const badgeStyles = StyleSheet.create((theme) => ({
  group: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    overflow: 'hidden',
    minWidth: 0,
    // No width of its own: it takes only what the name leaves, so the name is never cut for a badge. At zero it
    // takes back the title line's gap before it.
    flexBasis: 0,
    flexGrow: 1,
    flexShrink: 1,
    marginLeft: -HAPPIER_COLLECTION_ROW_METRICS.titleGap,
  },
  groupLead: { width: 0 },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    // A qualifier yields twice as fast as the title but keeps its glyph and a few letters, so a narrow
    // column still reads the title first (lab `.bdg`: flex 0 2 auto, min 46, max 92).
    flexShrink: 2,
    minWidth: 46,
    maxWidth: 92,
    gap: 3,
    marginLeft: HAPPIER_COLLECTION_ROW_METRICS.titleGap,
  },
  label: { color: theme.colors.text.tertiary, flexShrink: 1, minWidth: 0 },
}));

/**
 * Content that belongs to the work row above it (a Bot's readiness in the roster): like the row's detail lines it
 * starts at the row's leading edge, tucked under its title line, so it reads as part of that row, not a new one.
 */
export function CollectionRowFooter(
  props: Readonly<{
    children: React.ReactNode;
    testID?: string;
  }>,
) {
  return (
    <View
      testID={props.testID}
      style={footerStyles.footer}
    >
      {props.children}
    </View>
  );
}

const M = HAPPIER_COLLECTION_ROW_METRICS;
const footerStyles = StyleSheet.create((theme) => ({
  footer: {
    paddingLeft: M.padding.compact,
    paddingRight: M.padding.compact,
    // Tucks under the row's title line instead of starting a new row's rhythm.
    marginTop: -theme.space.s2,
    paddingBottom: theme.space.s8,
  },
}));
