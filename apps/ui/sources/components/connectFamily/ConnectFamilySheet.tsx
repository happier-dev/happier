import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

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

const stylesheet = StyleSheet.create((theme) => ({
  // A route that opens straight onto a question stands its sheet where the modal host stands a top-placed flow
  // sheet: the lab's gap from the top on a wide window, the bottom edge on a phone.
  page: {
    flex: 1,
    alignSelf: 'stretch',
    alignItems: 'center',
    paddingTop: MODAL_CARD_TOP_PLACEMENT_GAP_PX,
    paddingHorizontal: theme.space.s20,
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
  return (
    <View style={phone ? stylesheet.pagePhone : stylesheet.page}>
      <ModalCardFrame
        testID={props.testID}
        header="question"
        headerTop={props.step ? undefined : <ConnectFamilyHead end={props.end} phase={props.phase} captions={props.captions} />}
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
      >
        {props.children ? <ConnectFamilySheetBody ownsAnswer={!props.footer} fills={props.body === 'fill'}>{props.children}</ConnectFamilySheetBody> : null}
      </ModalCardFrame>
    </View>
  );
}
