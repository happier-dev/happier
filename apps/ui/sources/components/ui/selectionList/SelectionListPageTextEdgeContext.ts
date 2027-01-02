import * as React from 'react';

/**
 * The list is the page's body (`inputPlacement: 'body'`): its search, filters, section titles and rows start on the page
 * header's text edge (`HAPPIER_PAGE_METRICS.pageTextInsetPx`) instead of each part's own picker inset.
 */
export const SelectionListPageTextEdgeContext = React.createContext(false);

/** The search is a field over the rows (`inputPlacement: 'searchField'`): at every density they start and end on its edges. */
export const SelectionListFieldEdgeContext = React.createContext(false);
