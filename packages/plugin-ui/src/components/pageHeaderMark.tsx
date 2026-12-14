import { createContext, useContext, type ReactElement, type ReactNode } from 'react';
import { View } from 'react-native';

import { HAPPIER_PAGE_METRICS } from '../presentation/layout/pageMetrics.js';

/**
 * The glyph step of the mark slot a glyph stands in: a page header's mark, or a row's glyph box. An `Icon` or
 * `BrandMark` there draws at the slot's step whatever `size` it asked for, so the slot owns its mark's footprint (a
 * plugin's header and the host's identity header carry one mark size; a 20 px icon never overruns a row's 14 px box
 * into its title).
 */
const MarkSlotGlyphPxContext = createContext<number | undefined>(undefined);

export function usePageHeaderMarkGlyphPx(): number | undefined {
  return useContext(MarkSlotGlyphPxContext);
}

/** A row's leading glyph slot: the glyph inside draws at `glyphPx`, the slot's own mark step. */
export function MarkSlotGlyphPx(props: Readonly<{ glyphPx: number; children: ReactNode }>): ReactElement {
  return <MarkSlotGlyphPxContext.Provider value={props.glyphPx}>{props.children}</MarkSlotGlyphPxContext.Provider>;
}

/** The page header's leading mark in its one stable footprint; the mark never resizes the title beside it. */
export function PageHeaderMarkSlot(props: Readonly<{ children: ReactNode; testID?: string }>): ReactElement {
  return (
    <MarkSlotGlyphPxContext.Provider value={HAPPIER_PAGE_METRICS.pageHeaderMarkGlyphPx}>
      <View
        testID={props.testID}
        style={{
          width: HAPPIER_PAGE_METRICS.pageHeaderMarkSlotPx,
          height: HAPPIER_PAGE_METRICS.pageHeaderMarkSlotPx,
          // The glyph stands on the page's leading edge, where the section titles under the header start; the
          // slot's spare width falls between the mark and the title (TRIAGE-DESIGN-ACCEPT-250 F11).
          alignItems: 'flex-start',
          justifyContent: 'center',
        }}
      >
        {props.children}
      </View>
    </MarkSlotGlyphPxContext.Provider>
  );
}
