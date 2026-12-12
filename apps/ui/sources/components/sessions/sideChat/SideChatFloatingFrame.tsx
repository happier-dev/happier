import type * as React from 'react';
import type { FrameRect } from '@happier-dev/plugin-ui/presentation';

export type SideChatFloatingFrameProps = Readonly<{
  rect: FrameRect;
  viewport: FrameRect;
  minWidth: number;
  minHeight: number;
  headerHeight: number;
  collapsed: boolean;
    withdrawn?: boolean;
  order: number;
  /** The window's header: a press that starts there, outside its buttons, moves the window. */
  dragRegionRef: React.RefObject<unknown>;
  onFocus: () => void;
  onCommit: (rect: FrameRect) => void;
  children: React.ReactNode;
}>;

/** Floating windows are presented only on desktop web. */
export function SideChatFloatingFrame(
  _props: SideChatFloatingFrameProps,
): React.ReactNode {
  return null;
}
