import { HAPPIER_COLLECTION_LIST_METRICS, HAPPIER_FRESHNESS_LINE_METRICS, HAPPIER_ICON_BUTTON_SIZE, happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';
import { resolveIconButtonGlyphSize } from '@/components/ui/icons/iconButtonGlyphSize';
import * as React from 'react';
import { ScrollView, View, type ScrollViewProps } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { PluginUiScrollActivityProvider } from '@happier-dev/plugin-ui/advanced';
import { createScrollViewNearViewportTracker } from '@/components/widgets/nearViewport';

import { type ActionListItem } from '@/components/ui/lists/ActionListSection';
import { Item } from '@/components/ui/lists/Item';
import { collectionListStyles } from '@/components/ui/lists/collection/CollectionList';
import { HappierCollectionListMark } from '@happier-dev/plugin-ui/presentation';
import { useGlassSurfaceColor } from '@/components/ui/glass/useGlassSurfaceColor';
import { ScrollEdgeFades } from '@/components/ui/scroll/ScrollEdgeFades';
import { useScrollEdgeFades } from '@/components/ui/scroll/useScrollEdgeFades';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

const ROSTER_LIST_FADE_SIZE_PX = 18;

/** The head's end padding: its trailing icon buttons' glyphs end on the rows' text edge, as the columns do. */
export const RAIL_POPOVER_HEAD_TRAILING_INSET_PX = HAPPIER_COLLECTION_LIST_METRICS.contentInset
  - (HAPPIER_ICON_BUTTON_SIZE - resolveIconButtonGlyphSize(HAPPIER_ICON_BUTTON_SIZE)) / 2;

/**
 * The list's frame: it takes what the popover's height leaves after the header, any line above it and
 * the action rows (which vary with the freshness line and two-line actions), and scrolls inside it. Where
 * rows continue past an edge the list fades into the popover's own fill, so a row is never cut mid-text
 * against the rows beneath it without saying there is more.
 */
export function RailPopoverRosterList(
  props: Readonly<{ testID: string; children: React.ReactNode; initialViewportHeight?: number }>
    & Pick<ScrollViewProps, 'keyboardShouldPersistTaps'>,
) {
  const { theme } = useUnistyles();
  const fades = useScrollEdgeFades({ enabledEdges: { top: true, bottom: true } });
  const scrollRef = React.useRef<ScrollView>(null);
  const { initialViewportHeight } = props;
  const tracker = React.useMemo(() => createScrollViewNearViewportTracker(scrollRef, false, {
    overscan: false, initialViewportHeight,
  }), [initialViewportHeight]);
  // The same fill the floating panel paints behind this list, so the fade dissolves into it.
  const fadeColor = useGlassSurfaceColor(theme.colors.edge.floatingFill, 'floating', false);
  return (
    <View style={styles.listHost}>
      <ScrollView
        ref={scrollRef}
        testID={props.testID}
        style={styles.list}
        keyboardShouldPersistTaps={props.keyboardShouldPersistTaps ?? 'always'}
        scrollEventThrottle={32}
        onLayout={event => { fades.onViewportLayout(event); tracker.onLayout(event); }}
        onContentSizeChange={(width, height) => { fades.onContentSizeChange(width, height); tracker.onContentSizeChange(width, height); }}
        onScroll={event => { fades.onScroll(event); tracker.onScroll(event); }}
        onMomentumScrollEnd={fades.onMomentumScrollEnd}
      >
        <PluginUiScrollActivityProvider tracker={tracker}>{props.children}</PluginUiScrollActivityProvider>
      </ScrollView>
      {(['Top', 'Bottom'] as const).map((edge) => {
        const visible = edge === 'Top' ? fades.visibility.top : fades.visibility.bottom;
        return (
          <View
            key={edge}
            testID={`${props.testID}.fade${edge}`}
            pointerEvents="none"
            style={[styles.fade, edge === 'Top' ? styles.fadeTop : styles.fadeBottom, { opacity: visible ? 1 : 0 }]}
          >
            <ScrollEdgeFades
              color={fadeColor}
              size={ROSTER_LIST_FADE_SIZE_PX}
              edges={edge === 'Top' ? { top: true } : { bottom: true }}
            />
          </View>
        );
      })}
    </View>
  );
}

/**
 * The one hairline between a roster's sections (machine-surfaces-1204 round 3): full width, with the one rhythm on both
 * sides, so the text above and below it sits the same distance from it wherever a break falls.
 */
export function RailPopoverRosterRule(props: Readonly<{
  /**
   * The next section opens with a collection group label, whose own row already stands its text a little under its top:
   * the rule keeps only what is left of the rhythm, so the label's text still sits the one rhythm under the line.
   */
  beforeGroupLabel?: boolean;
  /** The section above ends on list rows, whose own padding already stands their text off the line. */
  afterRows?: boolean;
}>) {
  return <View style={[styles.rule, props.beforeGroupLabel ? styles.ruleBeforeGroupLabel : null, props.afterRows ? styles.ruleAfterRows : null]} />;
}

/**
 * The one anatomy of a rail roster popover (Bots, Machines): a head (a title with a quiet summary of
 * what it lists, or that summary alone on one line), the list itself, any blocks pinned under it, a
 * hairline, then the rows that add to it. Exactly one hairline parts each section. The list owns its
 * scrolling: put it in `RailPopoverRosterList` so it shrinks within `maxHeight`.
 */
export function RailPopoverRoster(
  props: Readonly<{
    testID: string;
    /** The popover's height: the header and the action rows stay whole, the list gives way. */
    maxHeight: number;
    /** The roster's name. A roster whose summary says it all (Machines) has none: the summary is its head. */
    title?: string;
    /** What the listed things are doing: at the end of the title line, or the head row itself without a title. */
    summary?: React.ReactNode;
    /** Replaces the head row while the roster is searched: the search field takes the whole row. */
    head?: React.ReactNode;
    /** The roster's name for assistive technology when it shows no title. */
    accessibilityLabel?: string;
    /** A second header line under the title (Bots: readiness). */
    subheader?: React.ReactNode;
    children?: React.ReactNode;
    /** Blocks that stay put under the scrolling list (Machines: the offline fold), each after one hairline. */
    pinned?: React.ReactNode;
    actions: ReadonlyArray<ActionListItem | null>;
    /**
     * While searching, the roster keeps the height it had: a popover grows from its anchor, so a list that narrows
     * would pull its head (and the field being typed in) out from under the pointer.
     */
    holdHeight?: boolean;
  }>,
) {
  const titled = props.title !== undefined;
  const height = React.useRef(0);
  const [held, setHeld] = React.useState<number | null>(null);
  const { holdHeight } = props;
  React.useLayoutEffect(() => { setHeld(holdHeight ? height.current : null); }, [holdHeight]);
  return (
    <View testID={props.testID} accessibilityLabel={props.accessibilityLabel}
      onLayout={(event) => { if (!holdHeight) height.current = event.nativeEvent.layout.height; }}
      style={{ maxHeight: props.maxHeight, ...(held ? { minHeight: Math.min(held, props.maxHeight) } : null) }}>
      {props.head ?? (titled ? (
        <View style={styles.header}>
          {/* A sentence title ("edge-1's system disk is nearly full") reads whole on two lines (F4). */}
          <Text style={styles.title} accessibilityRole="header" numberOfLines={2}>
            {props.title}
          </Text>
          {props.summary}
        </View>
      ) : (
        <View style={styles.headRow}>{props.summary}</View>
      ))}
      {titled && props.subheader ? (
        <View style={styles.subheader}>{props.subheader}</View>
      ) : null}
      {/* A search head draws its own line under it; the summary head takes the roster's one hairline. */}
      {titled || props.head ? null : <View style={[styles.rule, styles.headRule, styles.ruleBeforeGroupLabel]} />}
      {props.head ? <View style={styles.searchGap} /> : null}
      {props.children}
      {props.pinned}
      {/* A roster used to pick one of its things (choose a Bot) has no actions of its own beneath it. */}
      {props.actions.length > 0 ? <>
        <View style={[styles.rule, styles.actionsRule, props.pinned ? null : styles.ruleAfterRows]} />
        <RailPopoverRosterActions actions={props.actions} />
      </> : null}
    </View>
  );
}

/**
 * The rows that add to a roster (UI SYSTEM ORCH 2026-12-04): compact collection rows, the list's own row anatomy, so
 * "Add a machine" stands on the names' edge at the list's row height rather than as a menu row.
 */
function RailPopoverRosterActions(props: Readonly<{ actions: ReadonlyArray<ActionListItem | null> }>) {
  return (
    <View style={styles.actions}>
      {props.actions.filter((action): action is ActionListItem => action !== null).map(action => (
        <Item
          key={action.id}
          testID={action.testID}
          title={action.label}
          subtitle={action.subtitle}
          accessibilityLabel={action.accessibilityLabel}
          icon={action.icon ? <HappierCollectionListMark>{action.icon}</HappierCollectionListMark> : undefined}
          rightElement={action.right}
          disabled={action.disabled}
          destructive={action.destructive}
          density="compact"
          showChevron={false}
          pressableStyle={collectionListStyles.row}
          onPress={action.onPress}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // The list takes any height the roster holds (a search keeps the popover's height), so the add rows stay at its foot.
  listHost: { flexGrow: 1, flexShrink: 1, minHeight: 0 },
  list: { flexShrink: 1, minHeight: 0 },
  fade: { position: 'absolute', left: 0, right: 0, height: ROSTER_LIST_FADE_SIZE_PX },
  fadeTop: { top: 0 },
  fadeBottom: { bottom: 0 },
  header: {
    flexDirection: 'row',
    // The trailing menu stays on the title's first line when the title wraps.
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: theme.space.s12,
    // The roster's one text edge is its rows' (the collection column's `contentInset`, owner 2026-12-01).
    paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.contentInset,
    paddingTop: theme.space.s12,
    paddingBottom: theme.space.s4,
  },
  subheader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s12,
    paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.contentInset,
    paddingBottom: theme.space.s6,
    // The line may become the freshness chip ("As of 10:42 · Retry"): the header keeps the chip's height so
    // nothing beneath it moves when the counts turn stale.
    minHeight: HAPPIER_FRESHNESS_LINE_METRICS.chip.minHeightPx + theme.space.s6,
  },
  title: {
    // The roster's name leads its rows: the section-title step, one above the rows' meta and summary line.
    flexShrink: 1,
    ...Typography.default('semiBold'),
    ...happierPageTextMetrics('sectionTitle'),
    color: theme.colors.text.primary,
  },
  // The head row without a title (Machines): the counts on the left, icon buttons on the right, one line.
  headRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    // Counts on the rows' text edge; the trailing icon buttons' glyphs end on the same edge as the rows' columns.
    paddingLeft: HAPPIER_COLLECTION_LIST_METRICS.contentInset,
    paddingRight: RAIL_POPOVER_HEAD_TRAILING_INSET_PX,
    paddingTop: theme.space.s6,
    minHeight: theme.space.s32 + theme.space.s2,
  },
  // One rhythm (s12) from every hairline to the text on each side.
  rule: {
    flexShrink: 0,
    height: StyleSheet.hairlineWidth,
    marginVertical: theme.space.s12,
    backgroundColor: theme.colors.border.default,
  },
  headRule: { marginTop: theme.space.s6 },
  // Under a search head's own line, the list's first label keeps the same rhythm as under the hairline.
  searchGap: { height: theme.space.s4 },
  // A group label (`first`) stands its text 8 px under its top: 4 + 8 keeps the one 12 px rhythm.
  ruleBeforeGroupLabel: { marginBottom: theme.space.s4 },
  // A collection row stands its text 5 px inside its bottom edge (two lines in the compact row): 6 + 5 + its glyph
  // box keep the one 12 px rhythm above the line.
  ruleAfterRows: { marginTop: theme.space.s6 },
  // The add rows stand their text 8 px under their top: 4 + 8 keeps the one 12 px rhythm under the line.
  actionsRule: { marginBottom: theme.space.s4 },
  actions: {
    paddingTop: 0,
    paddingBottom: theme.space.s4,
  },
}));
