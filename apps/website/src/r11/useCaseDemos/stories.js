// Round 21 · figures for the use-case stories that no capture shows yet. Each one is drawn with the classes of the feature
// page it belongs to (styles/features/design.css and artifacts.css, plus use-cases/marketing.css for Northwind's Studio
// frames), so it reads exactly like /features/design and /features/artifacts. Northwind is the same fictional coffee roaster
// those pages and /use-cases/marketing show. stories.css only places the pieces.
import { mark, say, you } from '../engines/aui.js';
import { AGENT_TOOLS, PUBLIC_LINK } from '../data/artifacts.js';
import { I, frameBox, launchPage } from './marketing.js';

/* ── Design to code: a pinned Side Chat beside Studio, the agent editing the selected card while the canvas follows ── */

const SIDE_CHAT = `<div class="mk ed--design uc-sc">
  <div class="aui dz-win uc-sc__win" role="img" aria-label="Studio with Northwind’s winter launch page at desktop and phone width and a pinned Side Chat beside it. Asked to make the Regular plan stand out on both widths, Claude selected the Regular card in both frames and gave it the accent border; Undo is one press away.">
    <div class="uc-sc__chat" aria-hidden="true">
      <p class="uc-sc__h">${mark('claude', 14)}<b>Side Chat</b><small>Winter launch</small></p>
      <div class="uc-sc__feed">
        ${you('Make the Regular plan the obvious pick on both widths. Stay on our tokens.')}
        <p class="uc-sc__tool">${I.check}<span>Selected</span><b>Regular card</b><small>2 frames</small></p>
        <p class="uc-sc__tool">${I.check}<span>Border</span><b>accent</b></p>
        ${say('Done on desktop and phone. Regular now carries the <code>accent</code> border and the badge. Undo puts it back.')}
        <p class="uc-sc__undo"><span class="dz-btn">Undo</span><small>Revision 11</small></p>
      </div>
    </div>
    <div class="uc-sc__ed" aria-hidden="true">
      <div class="dz-bar mk-bar">
        <span class="dz-bar__id">${I.hashf}<b>Winter launch</b><small class="mk-hide-n">northwind-web · revision 11</small></span>
        <span class="dz-btn dz-btn--solid">${I.hammer}Implement</span>
      </div>
      <div class="mk-canvas uc-sc__canvas">
        <div class="mk-pair">
          <div class="mk-col mk-col--desk mk-hide-n"><p class="dz-frame__l">${I.hashf}<b>Launch · Desktop</b><span class="tnum">1440</span></p>${frameBox(launchPage({ hero: 'split' }), { cls: 'is-sel-pop' })}</div>
          <div class="mk-col mk-col--phone"><p class="dz-frame__l">${I.phone}<b>Phone</b><span class="tnum">390</span></p>${frameBox(launchPage({ vp: 'phone', hero: 'split' }), { vp: 'phone', cls: 'is-sel-pop' })}</div>
        </div>
      </div>
    </div>
  </div>
</div>`;

/* ── Client review: the Artifact page's own public-link options and agent reply, unchanged ───────────────────────────── */

const art = (html, label) =>
  `<div class="ed--artifacts uc-art" role="img" aria-label="${label}"><div aria-hidden="true">${html}</div></div>`;

export default {
  'design/side-chat': SIDE_CHAT,
  'client/public-link': art(
    PUBLIC_LINK,
    'Public link options for a document: anyone with the link can open it, it expires in 7 days after 10 opens, and it has been opened 3 times.',
  ),
  'client/agent-reply': art(
    AGENT_TOOLS,
    'Claude reads a comment left on the document, replies to it, and suggests an edit that waits for someone who can edit to accept it.',
  ),
};
