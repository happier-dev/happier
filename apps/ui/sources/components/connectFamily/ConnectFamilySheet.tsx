import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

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
function ConnectFamilySheetBody(props: Readonly<{ children: React.ReactNode; ownsAnswer: boolean }>) {
  const gutter = useFlowSheetGutterPx();
  return (
    <View style={{ paddingHorizontal: gutter, paddingBottom: props.ownsAnswer ? gutter : 0 }}>{props.children}</View>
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
    footer?: React.ReactNode;
    children?: React.ReactNode;
    onClose?: () => void;
    testID?: string;
    /** The question's test id when its consumer's heading keeps one across states; defaults to `<testID>-title`. */
    titleTestID?: string;
  }>,
) {
  const phone = useDeviceType() === 'phone';
  return (
    <View style={phone ? stylesheet.pagePhone : stylesheet.page}>
      <ModalCardFrame
        testID={props.testID}
        header="question"
        headerTop={<ConnectFamilyHead end={props.end} phase={props.phase} captions={props.captions} />}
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
        scrollHost="bounded"
        // No question's body scrolls itself, so the frame scrolls it; on a phone the picture and title leave with it.
        bodyScroll="auto"
        // The route holds the sheet at the top placement's gap, as the modal host holds a top-placed flow sheet: it never
        // re-centres, so it fits each state instead of keeping the height a press acted on (FO-VISUAL-C items 3 and 6).
        topPlacementDepth={0}
        presentation={phone ? 'sheet' : 'card'}
      >
        {props.children ? <ConnectFamilySheetBody ownsAnswer={!props.footer}>{props.children}</ConnectFamilySheetBody> : null}
      </ModalCardFrame>
    </View>
  );
}
