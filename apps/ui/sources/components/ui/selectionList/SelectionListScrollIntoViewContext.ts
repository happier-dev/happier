import * as React from 'react';

import type { ScrollItemLayoutRegistrar } from '@/components/ui/scroll/useScrollRectIntoView';

/** How an option row reports itself (by id and node) to the scroller that keeps the active option in view. */
export const SelectionListScrollIntoViewContext =
    React.createContext<ScrollItemLayoutRegistrar | null>(null);
