import * as React from 'react';

/**
 * Which side of a control its help opens on: the tooltip and the held-modifier key badge. Help opens below by
 * default; a bar that floats at the bottom of its page (the selection bar) has the page's
 * content right under it, so the controls on it ask for their help above.
 */
export type HelpTextSide = 'above' | 'below';

export const HelpTextSideContext = React.createContext<HelpTextSide>('below');
