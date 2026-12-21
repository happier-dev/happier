import { createContext, useContext, type ReactNode } from 'react';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';

export type WidgetPresentation = NonNullable<RenderContext['widgetPresentation']>;
export type WidgetPresentationProviderProps = Readonly<{
  value: WidgetPresentation | undefined;
  children?: ReactNode;
}>;
const WidgetPresentationContext = createContext<WidgetPresentation | undefined>(undefined);

/** Presentation facts supplied by the frame; changing them preserves the body's mounted lifetime. */
export function WidgetPresentationProvider(props: WidgetPresentationProviderProps) {
  return <WidgetPresentationContext.Provider value={props.value}>{props.children}</WidgetPresentationContext.Provider>;
}

/**
 * The body rows a size's footprint declares: two described list rows per grid row. A widget that lists rows
 * shows at most this many, so its last row ends whole at the card's foot; the page holds the rest.
 */
export function widgetFootprintBodyRows(footprint: Readonly<{ rowSpan: number }>): number {
  return footprint.rowSpan * 2;
}

/** Fit a prefix of whole rows or bands. Reserve the continuation only when some content cannot fit. */
export function fitWidgetBodyRows(input: Readonly<{
  count: number;
  allowance: number;
  rowHeight: number | ((index: number) => number);
  leadingHeight?: number;
  overflowHeight?: number;
}>): Readonly<{ count: number; remaining: number }> {
  const room = input.allowance - (input.leadingHeight ?? 0);
  const overflow = input.overflowHeight ?? 0;
  let height = 0;
  let count = 0;
  let countWithOverflow = 0;
  let heightWithOverflow = 0;
  while (count < input.count) {
    const rowHeight = typeof input.rowHeight === 'number' ? input.rowHeight : input.rowHeight(count);
    if (height + rowHeight > room) break;
    height += rowHeight;
    count++;
    if (height + overflow <= room) {
      countWithOverflow = count;
      heightWithOverflow = height;
    }
  }
  return count === input.count ? { count, remaining: Math.max(0, room - height) }
    : { count: countWithOverflow, remaining: Math.max(0, room - heightWithOverflow - overflow) };
}

/** Resolved size and actual body box, without adding data or execution authority. */
export function useWidgetPresentation(): WidgetPresentation | undefined {
  return useContext(WidgetPresentationContext);
}
