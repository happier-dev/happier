import { ALPHA_MODE } from './engines/alpha-shim.js';

export function selectPromotedRelease(latest = {}, promoteAlpha = ALPHA_MODE) {
  return (promoteAlpha && latest.alpha) || latest.stable;
}
