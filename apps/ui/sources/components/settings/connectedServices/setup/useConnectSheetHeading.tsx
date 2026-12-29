import * as React from 'react';
import type { CustomModalChromeCardConfig } from '@/modal/types';
import type { ConnectSheetContentProps } from './ConnectedServiceSetupModal';
import { createConnectSheetChrome } from './connectSheetChrome';
import { resolveConnectSheetBodyScroll } from './connectSheetOpening';

/**
 * The Connect sheet's head and footer: the service's mark above the question, one line of purpose, and the
 * footer the sheet composes from its flow's actions. Set when its words or actions change.
 */
export function useConnectSheetHeading(
  props: ConnectSheetContentProps,
  heading: Readonly<{
    title: string;
    subtitle: string;
    leading: React.ReactNode;
    leadingKey: string;
    /** The sheet's footer (null retires a previous step's); absent leaves the frame's own. */
    footer?: React.ReactNode | null;
    contentReady?: boolean;
    back?: CustomModalChromeCardConfig['back'];
  }>,
) {
  const { setChrome } = props;
  const bodyScroll = resolveConnectSheetBodyScroll(props.request);
  const leadingRef = React.useRef(heading.leading);
  leadingRef.current = heading.leading;
  React.useLayoutEffect(() => {
    setChrome?.({
      ...createConnectSheetChrome({
        title: heading.title,
        subtitle: heading.subtitle,
        testID: 'connect-sheet',
      }),
      headerTop: leadingRef.current,
      contentReady: heading.contentReady,
      ...(heading.back ? { back: heading.back } : {}),
      // Each step is its own screen (the catalog, then a service's form): a chosen service fits its form, while a
      // method switch inside it keeps the height the person acted on (ModalCardFrame bounded).
      screenKey: `connect:${heading.leadingKey}`,
      ...(heading.footer !== undefined ? { footer: heading.footer } : {}),
      // A sign-in's steps can outgrow the window: the body scrolls under the head (Share's list scrolls itself).
      bodyScroll,
    });
  }, [bodyScroll, heading.back, heading.contentReady, heading.footer, heading.leadingKey, heading.subtitle, heading.title, setChrome]);
}
