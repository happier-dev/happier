import { createContext, type ReactNode } from 'react';

/**
 * @internal What leads a page above its tabs, and its tab row, offered by `HappierTabs` to the selected panel's
 * primary scroll area: drawn there they scroll as one page, the lead away under the band and the tab row pinned
 * at the top. `claim` reports that a scroll area draws them, so the Tabs do not draw them above the panel too;
 * a panel with no scroll area of its own (a bounded chat) leaves them to the Tabs.
 */
export type HappierScrollHeadClaim = {
  selection: string | undefined;
  readPinnedOffset: () => number;
};

export type HappierScrollHeadInternal = Readonly<{
  lead: ReactNode;
  strip: ReactNode;
  /** The air between the lead, the row and the panel, the same as where the Tabs draw them above the panel. */
  gapPx: number;
  /** The selected tab: a switch while the row is pinned brings the new panel in at its top, under the row. */
  selection: string;
  claimed: HappierScrollHeadClaim | undefined;
  claim: (scroll: HappierScrollHeadClaim) => () => void;
}>;

export const HappierScrollHeadContextInternal =
  createContext<HappierScrollHeadInternal | null>(null);
