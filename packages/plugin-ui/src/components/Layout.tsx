import type { ReactElement, ReactNode } from 'react';

import { useHappierUiInsets } from '../environment/context.js';
import type {
  HappierAlignment,
  HappierJustification,
  HappierKeyboardShouldPersistTaps,
  HappierLayoutChangeEvent,
  HappierScrollEvent,
  HappierStyleProp,
} from '../presentation/portableTypes.js';
import {
  HappierScreen,
  HappierScrollArea,
  HappierStack,
  resolveHappierLayoutGap,
  type HappierLayoutGap,
} from '../presentation/layout/Layout.js';
import {
  HappierListDetailLayout,
  type HappierListDetailLayoutProps,
  type HappierListDetailLayoutState,
} from '../presentation/collection/ListDetailLayout.js';
import { HappierColumn, HappierColumns } from '../presentation/layout/Columns.js';
import { HappierContentInset } from '../presentation/layout/ContentInset.js';
import { usePluginTheme } from './PluginUiProvider.js';
import { useCollectionRailLabels, useCollectionRailSizing } from './collectionRailSizing.js';
import {
  type PluginUiFocusTarget,
  usePluginUiFocusTargetBindingInternal,
} from './Focus.js';

export type LayoutGap = HappierLayoutGap;
export type ListDetailLayoutState = HappierListDetailLayoutState;

export type ListDetailLayoutProps = Omit<HappierListDetailLayoutProps, 'gap'> & Readonly<{
  gap?: LayoutGap;
}>;

export type ColumnsProps = Readonly<{
  children?: ReactNode;
  columns?: 1 | 2 | 3 | 4;
  minColumnWidth?: number;
  gap?: LayoutGap;
  rowGap?: LayoutGap;
  testID?: string;
  style?: HappierStyleProp;
}>;

export type ColumnProps = Readonly<{
  children?: ReactNode;
  span?: 1 | 2 | 3 | 4;
  testID?: string;
  style?: HappierStyleProp;
}>;

/**
 * The measurement one layout box reports after the platform has laid it out.
 *
 * This is the whole responsive vocabulary an author needs: a box measures
 * itself and the surface decides what to do with the number. There is no
 * breakpoint table, dimensions hook or media-query layer above it, because a
 * plugin surface is sized by the host pane it is mounted in rather than by the
 * window.
 */
export type LayoutChangeEvent = HappierLayoutChangeEvent;

export type StackProps = Readonly<{
  children?: ReactNode;
  /** Fill the remaining space while allowing content to shrink inside a row or pane. */
  grow?: boolean;
  gap?: LayoutGap;
  wrap?: boolean;
  align?: HappierAlignment;
  justify?: HappierJustification;
  /** Logical focus target transferred by the mounted host after author state changes. */
  focusTarget?: PluginUiFocusTarget;
  /** Reports this box's resolved size and position after the platform lays it out. */
  onLayout?: (event: LayoutChangeEvent) => void;
  testID?: string;
  style?: HappierStyleProp;
}>;

export type RowProps = StackProps;

export type ContentInsetProps = Readonly<{
  children?: ReactNode;
  testID?: string;
}>;

/**
 * Places prose, facts and controls on the page's text edge, accounting for the host column's gutter.
 * Wrap non-fill content only; keep CodeBlock and other fill surfaces outside. Nested content adds no second inset.
 */
export function ContentInset(props: ContentInsetProps): ReactElement {
  return <HappierContentInset {...props} />;
}

export type ScreenProps = Readonly<{
  children?: ReactNode;
  safeArea?: boolean;
  /** Logical focus target transferred by the mounted host after author state changes. */
  focusTarget?: PluginUiFocusTarget;
  /** Reports this box's resolved size and position after the platform lays it out. */
  onLayout?: (event: LayoutChangeEvent) => void;
  testID?: string;
  style?: HappierStyleProp;
}>;

export type ScrollAreaProps = Readonly<{
  children?: ReactNode;
  horizontal?: boolean;
  /** Keep overflow such as touch hit frames from extending the web scroll range beyond laid-out content. */
  clipContentOverflow?: boolean;
  /** Keep the viewport mounted while a bounded child owns scrolling. */
  scrollEnabled?: boolean;
  keyboardShouldPersistTaps?: HappierKeyboardShouldPersistTaps;
  onScroll?: (event: HappierScrollEvent) => void;
  scrollEventThrottle?: number;
  /** Reports the scroll viewport's resolved size and position, not its content's. */
  onLayout?: (event: LayoutChangeEvent) => void;
  accessibilityLabel?: string;
  safeArea?: boolean;
  testID?: string;
  style?: HappierStyleProp;
  contentContainerStyle?: HappierStyleProp;
}>;

function useGap(gap: LayoutGap = 'medium'): number {
  const { spacing } = usePluginTheme();
  return resolveHappierLayoutGap(gap, spacing);
}

export function Screen({ children, safeArea = false, focusTarget, ...props }: ScreenProps): ReactElement {
  const { safeArea: safeAreaInsets } = useHappierUiInsets();
  const focusBinding = usePluginUiFocusTargetBindingInternal(focusTarget);
  return (
    <HappierScreen {...props} controlRef={focusBinding} safeAreaInsets={safeArea ? safeAreaInsets : undefined}>
      {children}
    </HappierScreen>
  );
}

export function Stack({ gap = 'medium', focusTarget, ...props }: StackProps): ReactElement {
  const focusBinding = usePluginUiFocusTargetBindingInternal(focusTarget);
  return <HappierStack {...props} controlRef={focusBinding} direction="vertical" gap={useGap(gap)} />;
}

export function Row({ gap = 'medium', focusTarget, ...props }: RowProps): ReactElement {
  const focusBinding = usePluginUiFocusTargetBindingInternal(focusTarget);
  return <HappierStack {...props} controlRef={focusBinding} direction="horizontal" gap={useGap(gap)} />;
}

export function ListDetailLayout({ gap = 'none', ...props }: ListDetailLayoutProps): ReactElement {
  const sizing = useCollectionRailSizing(props);
  const labels = useCollectionRailLabels(props.labels);
  return <HappierListDetailLayout {...props} {...sizing} labels={labels} gap={useGap(gap)} />;
}

export function Columns({ minColumnWidth, gap = 'medium', rowGap = 'medium', ...props }: ColumnsProps): ReactElement {
  return (
    <HappierColumns
      {...props}
      minColumnWidthPx={minColumnWidth}
      columnGap={useGap(gap)}
      rowGap={useGap(rowGap)}
      paddingHorizontal={0}
      paddingVertical={0}
    />
  );
}

export function Column(props: ColumnProps): ReactElement {
  return <HappierColumn {...props} />;
}

export function ScrollArea({ children, safeArea = false, ...props }: ScrollAreaProps): ReactElement {
  const { safeArea: safeAreaInsets } = useHappierUiInsets();
  return (
    <HappierScrollArea {...props} safeAreaInsets={safeArea ? safeAreaInsets : undefined}>
      {children}
    </HappierScrollArea>
  );
}
