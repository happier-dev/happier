import * as React from 'react';
import {
  Dimensions,
  ScrollView,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HAPPIER_COLLECTION_LIST_METRICS,
  HappierPressable,
  happierDiscretePressStyle,
  happierPressTransitionStyle,
} from '@happier-dev/plugin-ui/presentation';

import type { z } from 'zod';
import type { BotFacesLayoutSchema } from '@happier-dev/protocol/account/settings/accountSettings';

import type { OrderedBot } from '@/components/sessions/bots/botActivity';
import {
  orderedBotAccessibilityLabel,
  useOrderedBotNames,
  useOrderedBots,
} from '@/components/sessions/bots/botsSummary';
import { BotFaceMarker } from '@/components/sessions/bots/BotFaceMarker';
import { useNewSessionDockCoversHomeFaces } from '@/components/sessions/new/navigation/newSessionEntry';
import { useOptionalBotsRosterRuntime } from '@/components/sessions/bots/BotsRosterRuntime';
import { BOTS_GLYPH } from '@/components/sessions/bots/botsGlyph';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { useHorizontalScrollEdgeMask } from '@/components/ui/scroll/useHorizontalScrollEdgeMask';
import {
  createNearViewportTracker,
  isSpanNearViewport,
  readNearViewportBuildWindow,
  type NearViewportTracker,
} from '@/components/widgets/nearViewport';
import { Tooltip } from '@/components/ui/overlays/Tooltip';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useSetting } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { ItemGroup } from '@/components/ui/lists/ItemGroup';

import { HomeHubReadingColumn } from './HomeHubSectionList';

/**
 * Where the row of faces stands. `home` is phone Home's row under the greeting (lab mnBots B); `column` is the
 * Bots rail at the top of the desktop session list and `phoneList` the same rail on the phone's Sessions tab
 * (lab session-orchestration L1). Both list presentations use the Account layout choice.
 */
export type HomeBotFacesPresentation = 'home' | 'column' | 'phoneList';

/** `names: false` draws the faces alone, each name in its tooltip and accessible name. */
type FacesMetrics = Readonly<{ facePx: number; cellPx: number; nameLines: 1 | 2; names: boolean }>;

// Column Grid: 24 px faces in cells on the rows' gutter, as wide as puts the first face's edge on the column's text
// edge, with the rows' glyphs and labels under it (owner, 2026-12-01: one set of sidebar lines). The phone list keeps
// 30 in 62 (`botsRailPhone`).
const COLUMN_FACE_PX = 24;
const FACES_METRICS: Readonly<Record<HomeBotFacesPresentation, FacesMetrics>> = {
  home: { facePx: 44, cellPx: 60, nameLines: 1, names: true },
  column: {
    facePx: COLUMN_FACE_PX,
    cellPx: COLUMN_FACE_PX + 2 * (HAPPIER_COLLECTION_LIST_METRICS.contentInset - HAPPIER_COLLECTION_LIST_METRICS.rowInset),
    nameLines: 2,
    names: true,
  },
  phoneList: { facePx: 30, cellPx: 62, nameLines: 2, names: true },
};
/**
 * The sidebar's Row: the faces alone, left-aligned from the column's text edge with even gaps, each in a hover chip
 * that holds it with a little air (owner, 2026-12-01: wide names spilled past the text edge). Grid keeps the names.
 */
const COLUMN_ROW_FACE_INSET_PX = 4;
const COLUMN_ROW_METRICS: FacesMetrics = {
  facePx: COLUMN_FACE_PX,
  cellPx: COLUMN_FACE_PX + 2 * COLUMN_ROW_FACE_INSET_PX,
  nameLines: 1,
  names: false,
};

const MICRO_LINE_HEIGHT_PX = Number(Typography.variant('micro').lineHeight ?? 0);

/** The edge fade over a cut-off face: wide enough that the half face reads as "more", never as the end. */
const RAIL_FADE_PX = 36;

/**
 * The row of Bot faces: every Bot in roster order, one tap to its conversation, ending in All Bots
 * (the one roster). The person turns it off in Appearance or the list's View menu. When off, or
 * while its surface is not presented, nothing here reads the Bot projection.
 */
export const HomeBotFaces = React.memo(function HomeBotFaces(
  props: Readonly<{
    visible?: boolean;
    /**
     * Whether the faces may move: the surface is focused and nothing covers it. A surface that stays painted under a
     * sheet or screen (`visible` but not `animate`) keeps its faces still.
     */
    animate?: boolean;
    presentation?: HomeBotFacesPresentation;
  }>,
) {
  const layout = useSetting('botFacesLayout');
  const enabled = layout !== 'off';
  const visible = props.visible ?? true;
  // A surface that is not presented (a background tab, a hidden pane) reads no Bots; presented again, the
  // ordered projection is already in the store, so the faces come back in the same frame.
  const bots = useOrderedBots(enabled && visible);
  const dockCoversFaces = useNewSessionDockCoversHomeFaces();
  if (!enabled || bots.length === 0) return null;
  const presentation = props.presentation ?? 'home';
  const moving = visible && props.animate !== false && !dockCoversFaces;
  const row = <HomeBotFacesRow bots={bots} visible={moving} presentation={presentation} layout={layout === 'grid' ? 'grid' : 'row'} />;
  if (presentation !== 'home') return row;
  return (
    <HomeHubReadingColumn>
      {/* On the reading column's edges, like the brief's entry under it. */}
      <ItemGroup surface="none">{row}</ItemGroup>
    </HomeHubReadingColumn>
  );
});

type BotFacesLayout = Exclude<z.infer<typeof BotFacesLayoutSchema>, 'off'>;

function HomeBotFacesRow(
  props: Readonly<{ bots: readonly OrderedBot[]; visible: boolean; presentation: HomeBotFacesPresentation; layout: BotFacesLayout }>,
) {
  const names = useOrderedBotNames(props.bots);
  const navigateToSession = useNavigateToSession();
  const roster = useOptionalBotsRosterRuntime();
  const openBot = useEventCallback((bot: OrderedBot) => {
    void navigateToSession(bot.sessionId, { serverId: bot.serverId });
  });
  return <HomeBotFacesRowView {...props} names={names} onOpenBot={openBot} onOpenRoster={roster?.open} />;
}

/**
 * The row itself, from already-read Bots and names: the store-reading `HomeBotFaces` feeds it, and the dev specimen
 * draws it from fixtures.
 */
export function HomeBotFacesRowView(
  props: Readonly<{
    bots: readonly OrderedBot[];
    names: readonly string[];
    visible: boolean;
    presentation: HomeBotFacesPresentation;
    layout?: BotFacesLayout;
    onOpenBot: (bot: OrderedBot) => void;
    /** All Bots ends the row when the roster is reachable here. */
    onOpenRoster?: () => void;
  }>,
) {
  const { bots, names, visible, presentation, onOpenBot, onOpenRoster } = props;
  const { theme } = useUnistyles();
  const rail = presentation !== 'home';
  // A row windows its faces along x. Grid faces use the list's vertical viewport in useBotFaceMotionEligibility.
  const grid = rail && props.layout === 'grid';
  const facesOnly = presentation === 'column' && !grid;
  const metrics = facesOnly ? COLUMN_ROW_METRICS : FACES_METRICS[presentation];
  const pitch = metrics.cellPx + (rail ? 0 : theme.space.s12);
  const strip = useBotFacesStripTracker(!grid, pitch);
  const faces = (
    <>
      {bots.map((bot, index) => (
        <BotFaceStripCell
          key={bot.key}
          bot={bot}
          name={names[index] ?? ''}
          index={index}
          pitch={pitch}
          strip={strip}
          visible={visible}
          metrics={metrics}
          rail={rail}
          onOpenBot={onOpenBot}
        />
      ))}
      {onOpenRoster ? (
        <FaceCell
          testID="home-bot-faces.all"
          accessibilityLabel={t('bots.roster.all')}
          onPress={onOpenRoster}
          metrics={metrics}
          rail={rail}
          name={t('bots.roster.all')}
          emphasized={false}
        >
          <AllBotsMark sizePx={metrics.facePx} rail={rail} />
        </FaceCell>
      ) : null}
    </>
  );
  const accessibilityLabel = t('bots.title');
  if (grid) {
    return (
      <View testID="home-bot-faces" accessibilityLabel={accessibilityLabel}
        style={[styles.railScroller, styles.railRow, styles.wrappedRail]}>
        {faces}
      </View>
    );
  }
  return <ScrollableBotFaces rail={rail} facesOnly={facesOnly} strip={strip} accessibilityLabel={accessibilityLabel}>{faces}</ScrollableBotFaces>;
}

/**
 * The strip's window along x: the canonical near-viewport tracker on the strip's own scroller, quantised by one face's
 * pitch so a fling re-decides once per face, not once per frame. Before the strip lays out, the platform window width
 * stands in for its viewport.
 */
function useBotFacesStripTracker(stripped: boolean, pitch: number): NearViewportTracker | null {
  return React.useMemo(() => (stripped ? createNearViewportTracker({
    quantum: pitch,
    initialViewportHeight: Dimensions.get('window').width,
    overscan: false,
    axis: 'x',
  }) : null), [stripped, pitch]);
}

type StripPlacement = 'visible' | 'near' | 'far';

/**
 * Where a face's fixed cell sits against the strip's window: inside it (it may move), within the build window the
 * near-viewport owner prebuilds (one viewport behind, two ahead: its still drawing is mounted), or beyond (only the
 * cell's frame and name). Cells have a fixed pitch, so the span is known without measuring; a face re-renders only
 * when its own placement flips.
 */
function useStripPlacement(strip: NearViewportTracker | null, index: number, pitch: number, cellPx: number): StripPlacement {
  const read = React.useCallback((): StripPlacement => {
    if (!strip) return 'visible';
    const span = { top: index * pitch, height: cellPx };
    if (isSpanNearViewport(strip.getWindow(), span)) return 'visible';
    return isSpanNearViewport(readNearViewportBuildWindow(strip, true), span) ? 'near' : 'far';
  }, [strip, index, pitch, cellPx]);
  return React.useSyncExternalStore(strip?.subscribe ?? subscribeWithoutStrip, read, read);
}
const subscribeWithoutStrip = () => () => {};

/**
 * One Bot's cell. The cell (its press target, name and accessibility label) is always there, so every Bot stays
 * reachable and announced; its face mounts only near the strip's window and moves only inside it.
 */
const BotFaceStripCell = React.memo(function BotFaceStripCell(props: Readonly<{
  bot: OrderedBot;
  name: string;
  index: number;
  pitch: number;
  strip: NearViewportTracker | null;
  visible: boolean;
  metrics: FacesMetrics;
  rail: boolean;
  onOpenBot: (bot: OrderedBot) => void;
}>) {
  const { bot, name, metrics, rail, onOpenBot } = props;
  const placement = useStripPlacement(props.strip, props.index, props.pitch, metrics.cellPx);
  const onPress = useEventCallback(() => onOpenBot(bot));
  return (
    <FaceCell
      testID={`home-bot-faces.${bot.key}`}
      accessibilityLabel={orderedBotAccessibilityLabel(bot, name)}
      onPress={onPress}
      metrics={metrics}
      rail={rail}
      name={name}
      emphasized={rail && bot.activity === 'needsYou'}
    >
      {placement === 'far' ? (
        <View style={{ width: metrics.facePx, height: metrics.facePx }} />
      ) : (
        // The face says working with its mouth; needs-you adds the attention dot, as every row of faces does.
        <BotFaceMarker
          facts={bot.face}
          size={metrics.facePx}
          activity={bot.activity}
          motion
          visible={props.visible && placement === 'visible'}
          testID={`home-bot-faces.${bot.key}.face`}
        />
      )}
    </FaceCell>
  );
});

function ScrollableBotFaces(props: Readonly<{
  rail: boolean;
  facesOnly: boolean;
  strip: NearViewportTracker | null;
  accessibilityLabel: string;
  children: React.ReactNode;
}>) {
  const { strip } = props;
  const mask = useHorizontalScrollEdgeMask({ fadePx: RAIL_FADE_PX, style: props.facesOnly ? styles.facesScroller : props.rail ? styles.railScroller : undefined });
  const onScroll = useEventCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    mask.onScroll(event);
    strip?.onScroll(event);
  });
  const onLayout = useEventCallback((event: LayoutChangeEvent) => {
    mask.onViewportLayout(event);
    strip?.onLayout(event);
  });
  return mask.wrapScroller(
    <ScrollView
      testID="home-bot-faces"
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityLabel={props.accessibilityLabel}
      style={mask.scrollerStyle}
      contentContainerStyle={props.facesOnly ? styles.facesRow : props.rail ? styles.railRow : styles.row}
      onScroll={onScroll}
      onLayout={onLayout}
      onContentSizeChange={mask.onContentSizeChange}
      scrollEventThrottle={16}
    >
      {props.children}
    </ScrollView>,
  );
}

function FaceCell(
  props: Readonly<{
    testID: string;
    accessibilityLabel: string;
    onPress: () => void;
    metrics: FacesMetrics;
    /** The list rail's cells carry a hover chip; phone Home's faces stand on their own. */
    rail: boolean;
    name: string;
    emphasized: boolean;
    children: React.ReactNode;
  }>,
) {
  const { theme } = useUnistyles();
  const reducedMotion = useReducedMotionPreference();
  const { metrics } = props;
  const cell = (
    <HappierPressable
      testID={props.testID}
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel}
      onPress={props.onPress}
      style={(state) => [
        props.rail ? metrics.names ? styles.railCell : styles.faceCell : styles.homeCell,
        { width: metrics.cellPx },
        state.hovered ? styles.cellHovered : null,
        happierPressTransitionStyle(state.pressed, ['transform', 'background-color'], reducedMotion),
        happierDiscretePressStyle(state.pressed, reducedMotion),
        focusRingStyle({ focused: state.focused, color: theme.colors.border.focus }),
      ]}
    >
      {props.children}
      {metrics.names ? (
        <Text
          variant="micro"
          emphasis={props.emphasized ? 'medium' : undefined}
          numberOfLines={metrics.nameLines}
          style={[
            styles.name,
            props.emphasized ? styles.nameEmphasized : null,
            // Two-line names keep both lines' height, so a short name never lifts its face off the row's line.
            metrics.nameLines === 2 ? styles.nameTwoLines : null,
          ]}
        >
          {props.name}
        </Text>
      ) : null}
    </HappierPressable>
  );
  // Faces alone: the name is the face's tooltip (the shared tooltip owner); the cell stays the tab stop.
  return metrics.names ? cell : <Tooltip label={props.name} focusable={false}>{cell}</Tooltip>;
}

/** All Bots stands where a face would, as a quiet round mark, so the row ends on the roster instead of a count. */
function AllBotsMark(props: Readonly<{ sizePx: number; rail: boolean }>) {
  const { theme } = useUnistyles();
  return (
    <View
      style={[
        styles.allBots,
        // In the list's rail the mark is only its ring, on the column's own canvas (lab `cmp5`).
        props.rail ? styles.allBotsRail : null,
        { width: props.sizePx, height: props.sizePx, borderRadius: props.sizePx / 2 },
      ]}
    >
      <Icon name={BOTS_GLYPH} size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: 'row',
    gap: theme.space.s12,
    paddingVertical: theme.space.s8,
  },
  // The rail sits on the list's row gutter, so a face's hover chip lines up with the rows' chips under it.
  railScroller: {
    marginHorizontal: HAPPIER_COLLECTION_LIST_METRICS.rowInset,
    flexGrow: 0,
  },
  // No hairline under the rail: the space before the first group separates it (lab L1).
  railRow: {
    flexDirection: 'row',
    paddingTop: theme.space.s2,
    paddingBottom: theme.space.s8,
  },
  wrappedRail: {
    flexWrap: 'wrap',
  },
  // Faces alone, the row ends a section's distance above the first group label (owner, 2026-12-01): its chips' bottom
  // edge stands the section gap over that label, which itself sits its first-label offset low.
  facesScroller: {
    marginHorizontal: HAPPIER_COLLECTION_LIST_METRICS.rowInset,
    flexGrow: 0,
    marginBottom: HAPPIER_COLLECTION_LIST_METRICS.groupLabelPaddingTop - theme.space.s4 - HAPPIER_COLLECTION_LIST_METRICS.groupLabelFirstPaddingTop,
  },
  // Faces alone: the first face on the column's text edge (its chip's inset before it), the row one rail step tall
  // with the faces centred in it.
  facesRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: HAPPIER_COLLECTION_LIST_METRICS.contentInset - HAPPIER_COLLECTION_LIST_METRICS.rowInset - COLUMN_ROW_FACE_INSET_PX,
    paddingVertical: theme.space.s4,
  },
  faceCell: {
    alignItems: 'center',
    justifyContent: 'center',
    padding: COLUMN_ROW_FACE_INSET_PX,
    borderRadius: HAPPIER_COLLECTION_LIST_METRICS.rowRadius,
  },
  homeCell: {
    alignItems: 'center',
    gap: theme.space.s4,
  },
  railCell: {
    alignItems: 'center',
    gap: theme.space.s4,
    paddingTop: theme.space.s6,
    paddingBottom: theme.space.s4,
    paddingHorizontal: theme.space.s2,
    borderRadius: HAPPIER_COLLECTION_LIST_METRICS.rowRadius,
  },
  cellHovered: {
    backgroundColor: theme.colors.surface.hover,
  },
  name: {
    color: theme.colors.text.secondary,
    // The name keeps to its face's cell and truncates there, so neighbours never overlap.
    alignSelf: 'stretch',
    textAlign: 'center',
  },
  nameEmphasized: {
    color: theme.colors.text.primary,
  },
  nameTwoLines: {
    minHeight: 2 * MICRO_LINE_HEIGHT_PX,
  },
  allBots: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.colors.surface.elevated,
    borderWidth: 1,
    borderColor: theme.colors.border.default,
  },
  allBotsRail: {
    backgroundColor: 'transparent',
  },
}));
