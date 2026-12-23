import * as React from 'react';

/**
 * The list is the page's body (`inputPlacement: 'body'`): its search, filters, section titles and rows start on the page
 * header's text edge (`HAPPIER_PAGE_METRICS.pageTextInsetPx`) instead of each part's own picker inset.
 */
export const SelectionListPageTextEdgeContext = React.createContext(false);
