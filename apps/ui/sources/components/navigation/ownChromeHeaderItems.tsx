import * as React from 'react';
import { View } from 'react-native';
import type { NativeStackNavigationOptions } from 'expo-router/build/react-navigation/native-stack/index';

import { useHorizontalSafeAreaContentPadding } from '@/components/navigation/safeArea/HorizontalSafeArea';
import { useSideChatLauncherReservePx } from '@/components/sessions/sideChat/sideChatLauncherReserve';

type HeaderItemProps = Parameters<NonNullable<NativeStackNavigationOptions['headerRight']>>[0];
type RenderHeaderItem = (props: HeaderItemProps) => React.ReactNode;
type OwnChromeItem = Readonly<{
  type: 'custom';
  element: React.ReactElement;
  hidesSharedBackground: true;
}>;

const ownChromeItems =
  (render: RenderHeaderItem) =>
  (props: HeaderItemProps): OwnChromeItem[] => [
    {
      type: 'custom',
      element: <>{render(props)}</>,
      hidesSharedBackground: true,
    },
  ];

/** Only the iPhone's own bar draws these items. It ends them before the Side Chat button, as `Header` does for the app's bar. */
function TrailingBarItem(props: React.PropsWithChildren) {
  const reservePx = useSideChatLauncherReservePx();
  // Sideways the bar reaches past the safe area that the button stays inside.
  const { paddingRight } = useHorizontalSafeAreaContentPadding();
  const marginRight = reservePx > 0 ? reservePx + paddingRight : 0;
  return <View style={{ marginRight }}>{props.children}</View>;
}

const ownChromeTrailingItems =
  (render: RenderHeaderItem) =>
  (props: HeaderItemProps): OwnChromeItem[] => {
    const content = render(props);
    return content ? ownChromeItems(() => <TrailingBarItem>{content}</TrailingBarItem>)(props) : [];
  };

/**
 * A header control that draws its own Happier chrome (a filled button, a picker chip, the app's Back). iOS 26 backs a
 * bar's custom items with a shared glass capsule; under our own chrome that is a second border (owner, 2026-11-10:
 * Artifacts Save, the PRs & Issues Machine picker). On iOS the item hides that backing; every other header renders
 * `headerRight` as before. One control, one chrome.
 */
export function ownChromeHeaderRight(render: RenderHeaderItem) {
  return {
    headerRight: render,
    unstable_headerRightItems: ownChromeTrailingItems(render),
  };
}

/** The leading counterpart of `ownChromeHeaderRight`. */
export function ownChromeHeaderLeft(render: RenderHeaderItem) {
  return {
    headerLeft: render,
    unstable_headerLeftItems: ownChromeItems(render),
  };
}

/** Clears what `ownChromeHeaderRight` published. */
export const CLEARED_HEADER_RIGHT = Object.freeze({
  headerRight: undefined,
  unstable_headerRightItems: undefined,
});
