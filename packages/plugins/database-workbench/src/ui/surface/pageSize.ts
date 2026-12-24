/**
 * One display window of rows or relations. Further rows remain reachable
 * through the producer's continuation.
 */
export const WORKBENCH_DISPLAY_PAGE_ROWS = 50;

/**
 * One page of a Console result. A whole table through the Account's encrypted transport takes most of a minute
 * (60,000 narrow rows measured 51 s); a thousand rows cost about what one row does.
 */
export const CONSOLE_RESULT_PAGE_ROWS = 1000;
