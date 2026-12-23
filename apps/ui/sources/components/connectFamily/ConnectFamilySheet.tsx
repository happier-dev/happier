import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { useClaimPhoneBottomForPageBar } from '@/components/navigation/mobile/chrome/PageBarFoldedChrome';
import { ModalCardFrame, useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { MODAL_CARD_TOP_PLACEMENT_GAP_PX } from '@/modal/components/card/useModalCardDimensions';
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

const stylesheet = StyleSheet.create(() => ({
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
 * The connect family's signed-in sheet: the shared flow sheet (`ModalCardFrame` `question`) with the family picture in
 * its top slot (you, Home's mark and `end` on one arc), the question and its lead under it, and its answer in the
 * footer. Terminal links, device approval, Team invitations, shared Sessions and certificate sign-in all ask here.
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
    onClose?: () => void;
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
  return (
    <View style={phone ? stylesheet.pagePhone : stylesheet.page} onLayout={phone ? undefined : onPageLayout}>
      <ModalCardFrame
        testID={props.testID}
        header="question"
        headerTop={props.step ? undefined : <ConnectFamilyHead end={props.end} phase={props.phase} captions={props.captions} compact={compact} />}
        title={props.title}
        subtitle={props.subtitle}
        {...(props.testID
          ? {
              titleTestID: props.titleTestID ?? `${props.testID}-title`,
              subtitleTestID: `${props.testID}-subtitle`,
              closeButtonTestID: `${props.testID}-close`,
            }
          : null)}
        footer={props.footer}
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
    </View>
  );
}
