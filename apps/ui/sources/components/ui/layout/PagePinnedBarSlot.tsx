import * as React from 'react';

import { createElementSlot, useElementSlot, useFillElementSlot, type ElementSlot } from './elementSlot';
import { PagePinnedBar } from './PagePinnedBar';

/**
 * A page's one pinned action bar on a phone, filled by whatever part of the page holds the decision (a review's Apply
 * and Cancel, a failed step's decision). The page provides the slot only on a phone; elsewhere the decision stays in flow.
 */
export const createPagePinnedBarSlot = createElementSlot;

export const PagePinnedBarSlotContext = React.createContext<ElementSlot | null>(null);

/** Draws `children` in the page's pinned bar when the page has one, otherwise in place. */
export function PagePinned(props: Readonly<{ children: React.ReactNode }>) {
  const slot = React.useContext(PagePinnedBarSlotContext);
  useFillElementSlot(slot, props.children);
  return slot ? null : <>{props.children}</>;
}

/** The page's bar: rendered by the page beside its one scroller. */
export function PagePinnedBarHost(props: Readonly<{ slot: ElementSlot; testID: string }>) {
  const node = useElementSlot(props.slot);
  return node ? <PagePinnedBar testID={props.testID}>{node}</PagePinnedBar> : null;
}
