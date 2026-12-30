import * as React from 'react';

import type { ElementSlot } from '@/components/ui/layout/elementSlot';
import {
  createPagePinnedBarSlot,
  PagePinned,
  PagePinnedBarHost,
  PagePinnedBarSlotContext,
} from '@/components/ui/layout/PagePinnedBarSlot';

/** The Machine page's pinned action bar on a phone (MR10): the shared page slot under this page's own test id. */
export const createMachinePagePinnedBarSlot = createPagePinnedBarSlot;
export const MachinePagePinnedBarContext = PagePinnedBarSlotContext;
export const MachinePagePinned = PagePinned;

export function MachinePagePinnedBarHost(props: Readonly<{ slot: ElementSlot }>) {
  return <PagePinnedBarHost slot={props.slot} testID="machine-page-pinned-bar" />;
}
