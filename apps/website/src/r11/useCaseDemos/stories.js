// Round 21 · figures for the use-case stories that no capture shows yet. Each one is drawn with the classes of the feature
// page it belongs to (styles/features/design.css and artifacts.css, plus use-cases/northwind.css for Northwind's Studio
// frames), so it reads exactly like /features/design and /features/artifacts. Northwind is the same fictional coffee roaster
// those pages and /use-cases/marketing show. stories.css only places the pieces.
import { icon, mark, say, you } from '../engines/aui.js';
import { modularFigHTML } from '../engines/journey-figs.js';
import { workLoopHTML } from '../engines/work-loop.js';
import { I, frameBox, launchPage } from './marketing.js';

/* ── Design to code: a pinned Side Chat beside Studio, the agent editing the selected card while the canvas follows ── */

const SIDE_CHAT = `<div class="nwf ed--design uc-sc">
  <div class="aui dz-win uc-sc__win" role="img" aria-label="Studio with Northwind’s winter launch page at desktop and phone width and a pinned Side Chat beside it. Asked to make the Regular plan stand out on both widths, Claude selected the Regular card in both frames and gave it the accent border; Undo is one press away.">
    <div class="uc-sc__chat" aria-hidden="true">
      <p class="uc-sc__h">${mark('claude', 14)}<b>Side Chat</b><small>Winter launch</small></p>
      <div class="uc-sc__feed">
        ${you('Make the Regular plan the obvious pick on both widths. Follow our brand rules.')}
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

/* ── Client review: one design from start to finish ──────────────────────────────────────────────────────────────────
   Northwind's Winter launch (the hero and the share sheet in marketing.js) through the public link, the agent's reply to
   Ana's comment, and the refresh to the next revision. Drawn with the Artifacts page's public-link and agent pieces
   (.bal, .bas in features/artifacts.css), with this story's data. */

const art = (html, label) =>
  `<div class="ed--artifacts uc-art" role="img" aria-label="${label}"><div aria-hidden="true">${html}</div></div>`;
const seg = (opts, on) => `<span class="bal-seg">${opts.map((o) => (o === on ? `<b>${o}</b>` : `<span>${o}</span>`)).join('')}</span>`;
const linkCard = ({ sub, act, actSmall, rows, foot }) => `<div class="bal bx-glass">
  <p class="bal-h"><span class="bda-av is-globe">${I.globe}</span><span><b>Public link</b><small>${sub}</small></span><span class="bal-on" aria-hidden="true"></span></p>
  <p class="bal-act">${icon('eye', 14)}<b>${act}</b><small>${actSmall}</small></p>
  <div class="bal-url"><code>happier.dev/a/w9nt4r</code><span class="bda-mini">${I.link}Copy</span></div>
  <dl class="bal-rows">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
  <p class="bal-foot">${foot}</p>
</div>`;
const SWITCH_ON = '<span class="bal-sw is-on" aria-hidden="true"></span>';

const clientLink = (what) => linkCard({
  sub: `${what} · Design snapshot · revision 9`,
  act: 'Anyone with the link · expires in 7 days',
  actSmall: 'Opened 3 times',
  rows: [
    ['Who can open it', seg(['Anyone with the link', 'Signed-in viewers'], 'Anyone with the link')],
    ['Expires', seg(['7 days', '30 days', 'Never'], '7 days')],
    ['Allow comments', SWITCH_ON],
  ],
  foot: '<span class="bda-mini">Turn off</span><small>Turning it off stops the link at once.</small>',
});

const CLIENT_SNAPSHOT = linkCard({
  sub: 'Winter launch · what the client sees',
  act: 'Clients see revision 9',
  actSmall: 'Frozen when you published',
  rows: [
    ['Your draft', '<span class="bal-seg"><b>Revision 11</b><span>Private</span></span>'],
    ['Private comments', '<span class="bal-seg"><b>Not shared</b></span>'],
    ['Allow comments', SWITCH_ON],
  ],
  foot: '<small>Refresh the link when you want the client to see your latest revision.</small>',
});

const CLIENT_REFRESH = linkCard({
  sub: 'Winter launch · Design snapshot · revision 10',
  act: 'Refreshed to revision 10 at 4:30 PM',
  actSmall: 'Same address',
  rows: [
    ['Who can open it', seg(['Anyone with the link', 'Signed-in viewers'], 'Anyone with the link')],
    ['Expires', seg(['7 days', '30 days', 'Never'], '7 days')],
    ['Allow comments', SWITCH_ON],
  ],
  foot: '<span class="bda-mini">Turn off</span><small>Ana opens the same link and sees revision 10.</small>',
});

const CLIENT_REPLY = `<div class="bas bx-glass">
  <p class="bas-bar">${mark('claude', 14)}<b>Answer Ana’s comment</b><small>Claude Code · northwind-web</small></p>
  <div class="bas-feed">
    <p class="bas-you">Ana asked on the Winter launch link whether “Start a subscription” can say the price. Can you handle it?</p>
    <p class="bas-tool">${I.check}<span>Read</span><b>Ana’s comment</b><small>Phone layout</small></p>
    <p class="bas-tool">${I.check}<span>Replied to</span><b>Ana</b></p>
    <p class="bas-tool is-wait">${icon('pencil', 13)}<span>Proposed</span><b>Revision 10</b><small>Waiting for you to accept</small></p>
    <p class="bas-agent">I replied to Ana and proposed revision 10 with the price on the button. Her link changes only when you accept it and refresh.</p>
  </div>
</div>`;

export default {
  'design/side-chat': SIDE_CHAT,
  'client/public-link': art(
    clientLink('Winter launch'),
    'Public link options for the Winter launch design, revision 9: anyone with the link can open and comment on it, it expires in 7 days, and it has been opened 3 times.',
  ),
  'client/harbor-link': art(
    clientLink('Harbor &amp; Co'),
    'Public link options for the Harbor & Co design, revision 9: anyone with the link can open and comment on it, it expires in 7 days, and it has been opened 3 times.',
  ),
  'client/snapshot': art(
    CLIENT_SNAPSHOT,
    'The Winter launch public link shows revision 9, frozen when it was published, while your draft at revision 11 and your private comments stay in the project.',
  ),
  'client/agent-reply': art(
    CLIENT_REPLY,
    'Claude reads Ana’s comment on the Winter launch link, replies to her, and proposes revision 10 with the price on the button, waiting for you to accept it.',
  ),
  'client/refresh': art(
    CLIENT_REFRESH,
    'The Winter launch public link refreshed to revision 10 at the same address, still open to anyone with the link for 7 days.',
  ),
  // The software-factory story: one incident all the way round, small.
  'factory/loop': `<div class="aui wl-box" role="img" aria-label="One incident, all the way round: alert, Task, fix, checks, preview, review, you merge, you release, watched, and resolved, reopened or split.">${workLoopHTML({ compact: true })}</div>`,
  // The your-stack story's Trim step: the home's plugin sheet with SEO and Social already off, as a still figure.
  'stack/plugins': `<div class="uc-mod" role="img" aria-label="Built-in plugins with Design on and SEO and Social switched off; your tools Sentry, PostHog and Linear stay connected, and the workspace no longer shows SEO or Social. Saved data is kept."><div inert>${modularFigHTML({ off: ['seo', 'social'] })}</div></div>`,
};
