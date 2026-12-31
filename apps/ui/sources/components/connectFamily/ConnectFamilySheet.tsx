import * as React from 'react';
import { planetGlyphLayer } from '@happier-dev/brand/glyph-scene';
import { sheetPlanetGeometry } from '@happier-dev/brand/planet-placement';
import { useWindowDimensions, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { GlyphSurface } from '@/components/atmosphere/glyph/GlyphSurface';
import { useClaimPhoneBottomForPageBar } from '@/components/navigation/mobile/chrome/PageBarFoldedChrome';
import { FloatingScrim } from '@/components/ui/overlays/FloatingScrim';
import { useKeyboardHeight } from '@/hooks/ui/useKeyboardHeight';
import { ModalCardFrame, useFlowSheetFooterEdges, useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { MODAL_CARD_TOP_PLACEMENT_GAP_PX } from '@/modal/components/card/useModalCardDimensions';
import { SheetDismissProvider } from '@/modal/components/card/sheetDragDismiss';
import { useDeviceType } from '@/utils/platform/responsive';

import {
  ConnectFamilyHead,
  type ConnectFamilyCaption,
  type ConnectFamilyEnd,
  type ConnectFamilyPhase,
} from './ConnectFamilyHead';

/** Kept between the card and its column's edges. */
const PAGE_GUTTER_PX = 20;

/**
 * The frame sizes itself from the window; here it stands in a route's column (beside a sidebar, in a split), so it also
 * stays inside that. A plain style: the frame's own maximum is inline, which a registered web style cannot override.
 */
const CARD_IN_COLUMN = { maxWidth: '100%', flexShrink: 1 } as const;

const NO_BODY = { body: { paddingBottom: 0 }, footer: { paddingTop: 0 } } as const;

/** The room the planet rises in, from the last answer to the sheet's edge, and the picture it is drawn in with its halo. */
const PLANET_ROOM_PX = 140;
/** A phone's question with no words under its picture stands a little lower (connect lab final-1212 `foot` and `gap`). */
const PLANET_ROOM_PHONE_WORDLESS_PX = 132;
const PLANET_PICTURE_HEIGHT_PX = 192;
/** A window lower than this (a phone on its side, an open keyboard) keeps its height for the question and its answers. */
const PLANET_MIN_WINDOW_HEIGHT_PX = 640;

const stylesheet = StyleSheet.create((theme) => ({
  // A wide sheet keeps the lab's air over the picture; a phone's sheet with captions has it already.
  head: {
    alignSelf: 'stretch',
    alignItems: 'center',
  },
  headWide: {
    alignSelf: 'stretch',
    alignItems: 'center',
    paddingTop: theme.space.s20,
  },
  // With no words under it, the picture keeps the lab's gap to the question (final-1212: 32 below its line).
  headWordless: {
    paddingBottom: theme.space.s20,
  },
  headWordlessPhone: {
    paddingTop: theme.space.s16,
    paddingBottom: theme.space.s4,
  },
  scrim: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  planet: {
    position: 'absolute',
    height: PLANET_PICTURE_HEIGHT_PX,
    pointerEvents: 'none',
  },
  // A route that opens straight onto a question stands its sheet where the modal host stands a top-placed flow
  // sheet: the lab's gap from the top on a wide window, the bottom edge on a phone.
  page: {
    flex: 1,
    alignSelf: 'stretch',
    alignItems: 'center',
    paddingTop: MODAL_CARD_TOP_PLACEMENT_GAP_PX,
    paddingHorizontal: PAGE_GUTTER_PX,
    paddingBottom: PAGE_GUTTER_PX,
  },
  fill: {
    flex: 1,
    minHeight: 0,
  },
  pagePhone: {
    flex: 1,
    alignSelf: 'stretch',
    justifyContent: 'flex-end',
  },
}));

/**
 * The question's body stands on the flow sheet's edge, the same edge as its footer (24 wide, 20 on a phone). A body
 * that carries its own answer (no footer) keeps that edge below its last control too.
 */
function ConnectFamilySheetBody(props: Readonly<{ children: React.ReactNode; ownsAnswer: boolean; fills: boolean }>) {
  const gutter = useFlowSheetGutterPx();
  return (
    <View style={[props.fills ? stylesheet.fill : null, { paddingHorizontal: gutter, paddingBottom: props.ownsAnswer ? gutter : 0 }]}>{props.children}</View>
  );
}

/**
 * The sheet's foot, the same in every state (labs first-open connect `moment.js`, mcp-connect r2 to r5): the answers, and
 * the brand's planet rising under them at the sheet's edge. It stands still; the picture in the head carries the motion.
 */
function ConnectFamilySheetFoot(props: Readonly<{ phone: boolean; wordless: boolean; children?: React.ReactNode }>) {
  const { theme } = useUnistyles();
  const edges = useFlowSheetFooterEdges(props.phone);
  const windowHeight = useWindowDimensions().height;
  const keyboardOpen = useKeyboardHeight() > 0;
  const [width, setWidth] = React.useState(0);
  const onLayout = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
  const scene = React.useMemo(
    () => [
      planetGlyphLayer({
        geometry: sheetPlanetGeometry({ width, height: PLANET_PICTURE_HEIGHT_PX }, { phone: props.phone }),
        digits: true,
        soft: props.phone,
      }),
    ],
    [props.phone, width],
  );
  const room = props.phone && props.wordless ? PLANET_ROOM_PHONE_WORDLESS_PX : PLANET_ROOM_PX;
  const rises = windowHeight >= PLANET_MIN_WINDOW_HEIGHT_PX && !keyboardOpen;
  return (
    <View style={{ paddingBottom: rises ? room - edges.bottomPx : 0 }}>
      {rises ? (
        <View
          testID="connect-family-planet"
          onLayout={onLayout}
          style={[stylesheet.planet, { left: -edges.gutterPx, right: -edges.gutterPx, bottom: -edges.bottomPx }]}
        >
          {width > 0 ? (
            <GlyphSurface width={width} height={PLANET_PICTURE_HEIGHT_PX} scene={scene} theme={theme.dark ? 'dark' : 'light'} motion={null} />
          ) : null}
        </View>
      ) : null}
      {props.children}
    </View>
  );
}

/**
 * The connect family's signed-in sheet: the shared flow sheet (`ModalCardFrame` `question`) with the family picture in
 * its top slot (you, Home's mark and `end` on one arc), the question and its lead under it, and its answer in the
 * footer over the planet, on the shared scrim over the page behind. Terminal links, device approval, Team invitations, shared Sessions and certificate sign-in all ask here.
 */
export function ConnectFamilySheet(
  props: Readonly<{
    end: ConnectFamilyEnd;
    phase: ConnectFamilyPhase;
    /** How it works: what each end does, under the picture. */
    captions?: readonly [ConnectFamilyCaption, ConnectFamilyCaption, ConnectFamilyCaption];
    title?: string;
    subtitle?: string;
    /** One step inside the question: its own heading, with no picture. */
    step?: string;
    /** The body scrolls between the head and the answer; `fill` gives it the sheet's whole height to scroll itself. */
    body?: 'fill';
    footer?: React.ReactNode;
    children?: React.ReactNode;
    /** Leaves the question, or returns `false` when this sheet goes on to its next step. */
    onClose?: () => void | false;
    testID?: string;
    /** The question's test id when its consumer's heading keeps one across states; defaults to `<testID>-title`. */
    titleTestID?: string;
  }>,
) {
  const phone = useDeviceType() === 'phone';
  useClaimPhoneBottomForPageBar(props.footer != null);
  // A column that cannot hold the card at its own width reads as a phone's sheet does: phone head, and the head
  // scrolls with the body, so large text or a long name never leaves the choices without room.
  const [compact, setCompact] = React.useState(false);
  const onPageLayout = React.useCallback((event: LayoutChangeEvent) => {
    const width = event.nativeEvent.layout.width;
    if (width > 0) setCompact(width - 2 * PAGE_GUTTER_PX < HAPPIER_PAGE_METRICS.dialogWidthPx.wide);
  }, []);
  const wordless = !props.step && !props.captions;
  // Dragging a phone's sheet down answers as its Close does; while the answer runs it settles back where it was.
  const { onClose, phase } = props;
  const dismiss = () => (phase === 'running' ? false : onClose?.());
  return (
    <View style={phone ? stylesheet.pagePhone : stylesheet.page} onLayout={phone ? undefined : onPageLayout}>
      <FloatingScrim style={stylesheet.scrim} />
      <SheetDismissProvider isBottomSheet={phone} onDismiss={phone && props.onClose ? dismiss : null}>
        <ModalCardFrame
          testID={props.testID}
          header="question"
          headerTop={props.step ? undefined : (
            <View style={phone || compact ? [stylesheet.head, phone && wordless ? stylesheet.headWordlessPhone : null]
              : [stylesheet.headWide, wordless ? stylesheet.headWordless : null]}>
              <ConnectFamilyHead end={props.end} phase={props.phase} captions={props.captions} compact={compact} />
            </View>
          )}
          title={props.title}
          subtitle={props.subtitle}
          {...(props.testID
            ? {
                titleTestID: props.titleTestID ?? `${props.testID}-title`,
                subtitleTestID: `${props.testID}-subtitle`,
                closeButtonTestID: `${props.testID}-close`,
              }
            : null)}
          footer={<ConnectFamilySheetFoot phone={phone} wordless={wordless}>{props.footer}</ConnectFamilySheetFoot>}
          // A question with nothing between its words and its answer keeps the words' own gap alone (lab r2 `a-signedout`).
          {...(props.children ? null : { bodyStyle: NO_BODY.body, footerStyle: NO_BODY.footer })}
          // The page behind is there to be recognised, not read through the question.
          material="solid"
          onClose={props.onClose}
          size="md"
          scrollHost={props.body === 'fill' ? 'body' : 'bounded'}
          bodyScroll={props.body === 'fill' ? 'none' : 'auto'}
          screenKey={props.step}
          // The route holds the sheet at the top placement's gap, as the modal host holds a top-placed flow sheet: it never
          // re-centres, so it fits each state instead of keeping the height a press acted on (FO-VISUAL-C items 3 and 6).
          topPlacementDepth={0}
          presentation={phone ? 'sheet' : 'card'}
          compact={compact}
          // The app being connected chooses its name, so a long one leaves with the scroll instead of holding the choices out
          // of sight. A question that fits its card scrolls nothing.
          scrollsHead
          style={phone ? undefined : CARD_IN_COLUMN}
        >
          {props.children ? <ConnectFamilySheetBody ownsAnswer={!props.footer} fills={props.body === 'fill'}>{props.children}</ConnectFamilySheetBody> : null}
        </ModalCardFrame>
      </SheetDismissProvider>
    </View>
  );
}
