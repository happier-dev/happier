import { createContext } from 'react';

/**
 * Whether the controls inside an area are in the page's Tab order (web). A keyboard grid (WAI-ARIA) is one Tab stop:
 * its row publishes `false` while it is not the active row, and every shared control inside leaves the order without
 * being told. A control's own keys, press and script focus are unchanged.
 */
export const HappierControlsInTabOrderContext = createContext(true);
