// Which home renders: the long hub (home-long.js, the default) or the short page (home-short.js, index.html?short=1). The
// mode is decided once, in index.html's head, as html[data-home]; each module renders only in its own mode, before
// home.js wires the parts it owns (hero, downloads, install, dusk).
import * as long from './home-long.js';
import * as short from './home-short.js';
import { armJourneyFigs } from './journey-figs.js';

const mode = short.SHORT ? short : long;
// "Keep only what you use" (#modular) is in both homes; its plugin sheet is server-rendered (home.ts) and armed here.
armJourneyFigs(document.getElementById('modular'));
export const armPage = () => mode.armPage();
export const paintNear = () => mode.paintNear();
export { setTrailActive, setDepth, setTool } from './home-long.js';
// The size of a machine or tool's dot icon in a row; home.js's "Everything else" grid reads it.
export const EX_ICON_ATTRS = 'data-size="56" data-pitch="2.3"';
