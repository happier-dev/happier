import * as React from 'react';

/** Where an anchored popover's control stands: the surface edge that faces it, and its centre along that edge. */
export type PopoverAnchorPoint = Readonly<{ side: 'top' | 'bottom'; x: number }>;

/** Null while unplaced, beside its control, or slid over it (`fit: 'shift'`): then no edge faces the control. */
export const PopoverAnchorPointContext = React.createContext<PopoverAnchorPoint | null>(null);
