// The app's Artifact viewer, as it opens beside the library: a title, one line of facts, and what you can do with it.
import { icon } from '../../engines/aui.js';

/** `body` is the Artifact itself. `history` makes its History button a real one. */
export const viewer = ({ g = 'image', title, facts, body, history = false, tail = '' }) => `<div class="aui vw"><div class="vw__h"><p>${icon(g, 17)}<b>${title}</b></p><small>${facts}</small>
  <div>${history ? `<button type="button" class="vw__b" aria-pressed="false" data-history>${icon('clock', 15)}<span>History</span></button>` : `<span class="vw__b">${icon('clock', 15)}<span>History</span></span>`}<a class="vw__b vw__b--on" href="#sharing">${icon('upload', 15)}<span>Share</span></a></div></div>${body}</div>${tail}`;
