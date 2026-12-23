import {
  HAPPIER_COLLECTION_LIST_METRICS,
  HAPPIER_PAGE_METRICS,
} from '@happier-dev/plugin-ui/presentation';

/**
 * A plugin page's column gutter: the boxes a plugin composes (a Collection's toolbar, its rows' hover and selection
 * fills, a banner) stand on the row inset from the pane edge, and text stands on the content inset (UISYS-RHYTHM
 * 8bdbcaed361: fills 8, text 20). A phone's column keeps its box edge (`toolsInset`). The App page, its loading frames
 * and a Details tab share it (`PluginPageColumnEdges`).
 */
export const pluginPageContentFrameStyle = {
  flex: 1,
  width: '100%',
  paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.toolsInset,
} as const;

/** A canvas page draws the whole page itself, its header included, so it runs to the pane's edges. */
export const pluginCanvasPageFrameStyle = {
  flex: 1,
  width: '100%',
  paddingHorizontal: 0,
} as const;

/**
 * Whether a Collection page in this column folds its toolbar: its stage is the main region less the column gutter on
 * both sides, against the shared fold width. A page whose Collection has not mounted yet (the cold entry skeleton)
 * reads the same verdict, so the toolbar row it reserves is the one that lands.
 */
export function pluginPageToolbarFolds(mainRegionWidthPx: number): boolean {
  return (
    mainRegionWidthPx - 2 * pluginPageContentFrameStyle.paddingHorizontal <
    HAPPIER_PAGE_METRICS.toolbarFoldBelowWidthPx
  );
}
