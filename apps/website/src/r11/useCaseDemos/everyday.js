// Step figures for the use cases of people who don't write code: a shop, a price list, a project strangers help with. Drawn on the .aui kit
// (engines/aui.js) and only as large as a step card needs them. The shop is Rye & Co.'s neighbour, a potter; nobody in here exists.
import { btn, group, icon, notice, row, say, you } from '../engines/aui.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
/** A figure: its whole text for somebody who can't see it, then the body. */
const fig = (label, body) => `<div class="aui aui--sheet" role="img" aria-label="${esc(label)}"><div class="aui-body" aria-hidden="true">${body}</div></div>`;
const top = (title, sub) => `<div class="aui-sheet__h"><b>${title}</b><small>${sub}</small></div>`;
const acts = (...b) => `<div class="aui-acts">${b.join('')}</div>`;
/** Old and new, side by side, as the app shows a change where it stands. */
const was = (a, b) => `<span class="aui-row__meta"><s style="opacity:.6">${a}</s>&nbsp; <b style="color:var(--fg)">${b}</b></span>`;
/** A few rows of a spreadsheet: row numbers, a name, a price. A price of two is a change. */
const cell = 'border:1px solid var(--line);padding:6px 12px;';
const sheetOf = (rows, from, tone = '') => `<table style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:0"><tbody>${rows.map(([a, b], i) => `<tr><td style="${cell}width:34px;color:var(--fg-3);text-align:center">${from + i}</td><td style="${cell}">${a}</td><td style="${cell}text-align:right;font-variant-numeric:tabular-nums;background:rgba(47,158,100,${Array.isArray(b) ? '.22' : tone || '.07'})">${Array.isArray(b) ? `<s style="opacity:.6">${b[0]}</s>&nbsp;&nbsp;<b>${b[1]}</b>` : b}</td></tr>`).join('')}</tbody></table>`;

const ADMIN = fig(
  'Happier Voice has filled in the shop’s own admin page: 12 winter plates at 20% off, €40 is now €32. Ready to publish, with Cancel, Edit and Publish.',
  `${group({ rows: [row({ g: 'tag', title: 'Winter plates', sub: '12 products', right: was('€40', '€32') }), row({ g: 'clock', title: 'Sale', sub: '20% off', meta: 'Until 6 January' })] })}
  ${notice({ title: 'Ready to publish', text: 'Nobody sees it yet. Say “publish it”, or tap.', acts: `${btn('Cancel', 'text')}${btn('Edit')}${btn('Publish', 'primary')}` })}`,
);
const HEADLINE = fig(
  'The live page in Happier’s browser: the headline “Autumn colours for your table” becomes “Winter plates, 20% off”. One change, not published yet, with a preview on a computer and a phone.',
  `${top('shop.example.com', '1 change · only you see it')}
  ${group({ rows: [row({ g: 'pencil', title: 'Winter plates, 20% off', sub: '<s>Autumn colours for your table</s>' }), row({ g: 'eye', title: 'Look at it first', right: `<span style="display:flex;gap:10px">${icon('monitor', 17)}${icon('phone', 17)}</span>` })] })}
  ${acts(btn('Undo'), btn('Publish', 'primary'))}`,
);
const PRICE = fig(
  'Prices for resellers, an Excel file: six cells selected, the third one changed from €17 to €19, the others as they were. Undo or Keep.',
  `${top('Prices for resellers.xlsx', 'Prices, B2 to B7')}
  ${sheetOf([['Cup', '€9'], ['Bowl', '€14'], ['Bowl, large', ['€17', '€19']], ['Plate', '€22'], ['Jug', '€31'], ['Teapot', '€48']], 2)}
  ${acts(btn('Undo'), btn('Keep', 'primary'))}`,
);
const BARS = [14, 17, 12, 15, 19, 21, 11, 16, 13, 14, 18, 20, 9, 8];
const TELL = fig(
  'Tell me when fewer than 10 orders come in a day, two days in a row. In the last two weeks it would have told you once. Two bars at the end are below the line.',
  `<p class="aui-say">Tell me when <b>fewer than 10</b> orders come in a <b>day</b>, <b>two days in a row</b>.</p>
  <svg viewBox="0 0 400 128" width="100%" style="display:block;margin:14px 0 6px">${BARS.map((v, i) => `<rect x="${6 + i * 28}" y="${118 - v * 5}" width="18" height="${v * 5}" rx="4" fill="${v < 10 ? '#d98a2b' : 'currentColor'}" opacity="${v < 10 ? 1 : 0.28}"/>`).join('')}<path d="M0 68H400" stroke="#d98a2b" stroke-width="2" stroke-dasharray="6 6"/></svg>
  ${group({ rows: [row({ g: 'bell', title: 'Would have told you once', sub: 'In the last two weeks' })] })}`,
);
const UNPAID = fig(
  'Who hasn’t paid yet? Three rows from the shop’s database, all open: Anna Holm, €42, for 9 days; Piet Smit, €68, for 6 days; Café Lumen, €115, for 2 days. The login may only read.',
  `${you('Who hasn’t paid yet?')}
  ${group({ rows: [['Anna Holm', '€42', 'Open for 9 days'], ['Piet Smit', '€68', 'Open for 6 days'], ['Café Lumen', '€115', 'Open for 2 days']].map(([title, meta, sub]) => row({ title, sub, meta })) })}
  <p class="aui-note">3 rows from invoices · read only</p>`,
);
const TELEGRAM = fig(
  'A Telegram chat with the Bot Shop: “How did today go?” It answers: 23 orders, €1,140, the most wanted was the large bowl, three haven’t paid yet, and two people have written.',
  `<div class="aui-head"><span class="aui-head__mark">${icon('chat', 18)}</span><span class="aui-head__t"><b>Shop</b><small>Your Bot, in Telegram</small></span></div>
  ${you('How did today go?')}
  ${say('23 orders, €1,140. Most wanted: the large bowl. Three haven’t paid yet.')}
  ${say('Two people asked something. One of them needs you: can the jug go in the dishwasher?')}`,
);

/* Open source: a library called lantern, and people who send it things. */
const SORTED = fig(
  '43 open issues, sorted: 31 labelled, 7 there already and linked, 5 for you. The first question: is “Keep a session for a year” a bug or a wish?',
  `${top('43 open issues', 'lantern · sorted while you were at work')}
  ${group({ rows: [row({ g: 'tag', title: 'Labelled', meta: '31' }), row({ g: 'copy', title: 'There already', sub: 'Linked to the first one', meta: '7' })] })}
  ${notice({ title: '5 for you', text: '“Keep a session for a year.” Is that a bug, or a wish?', acts: `${btn('Bug')}${btn('Wish')}${btn('Open', 'text')}` })}`,
);
const ALIKE = fig(
  'Find what these twelve have in common: nine are one bug, the store closes before the last write; two are the same wish for Windows; one is a question the docs answer. Start the fix.',
  `${you('Find what these have in common.', '12 issues')}
  ${group({ rows: [row({ g: 'wrench', title: 'Nine are one bug', sub: 'The store closes before the last write' }), row({ g: 'sparkle', title: 'Two are the same wish', sub: 'Shorter paths on Windows' }), row({ g: 'chat', title: 'One is a question', sub: 'The docs answer it' })] })}
  ${acts(btn('Change the split'), btn('Start', 'primary'))}`,
);
const STRANGER = fig(
  'Pull request #2512, Add Redis session store, from an outside contributor. Setup waits for you: no workspace is prepared until you approve, and the next commit asks again. Approve setup, or not now.',
  `<div class="aui-head"><span class="aui-head__mark">${icon('branch', 18)}</span><span class="aui-head__t"><b>Add Redis session store</b><small>#2512 · outside contributor</small></span></div>
  ${group({ rows: [row({ g: 'search', title: 'Review', sub: 'Commit 4e1c9a2', meta: 'Quick' })] })}
  ${notice({ title: 'Setup waits for you', text: 'No workspace is prepared until you approve. The next commit asks again.', acts: `${btn('Approve setup', 'primary')}${btn('Not now')}` })}`,
);
const RELEASE = fig(
  'A drafted release, lantern 4.2: sessions in Redis, by yusuf-k; the last write is never lost, by ines; shorter paths on Windows, by three people. Nothing blocks it. Edit or Publish.',
  `${top('lantern 4.2', 'Draft · everything merged since 4.1')}
  ${group({ rows: [row({ g: 'plus', title: 'Sessions in Redis', meta: 'yusuf-k' }), row({ g: 'wrench', title: 'The last write is never lost', meta: 'ines' }), row({ g: 'check', title: 'Nothing blocks it', sub: 'All checks passed' })] })}
  ${acts(btn('Edit'), btn('Publish', 'primary'))}`,
);

/* Office: an offer for machines, a workbook and a deck. */
const FEW = [['Frame', '€860'], ['Motor', '€2,300'], ['Belt', '€1,180'], ['Guard', '€410']];
const tabsOf = (on) => `<p style="display:flex;gap:18px;margin:0 0 14px;font-size:14px;color:var(--fg-3)">${['Offer', 'Prices', 'Terms'].map((t) => (t === on ? `<b style="color:var(--fg)">${t}</b>` : `<span>${t}</span>`)).join('')}</p>`;
const OPEN = fig(
  'Offer for Harbor & Co, an Excel file open on a phone, on its sheet Prices: Frame €860, Motor €2,300, Belt €1,180, Guard €410. The other sheets are Offer and Terms.',
  `${top('Offer Harbor &amp; Co.xlsx', 'Excel · 3 sheets')}${tabsOf('Prices')}${sheetOf(FEW, 4, '.0')}`,
);
const POINT = fig(
  'A message to the agent with the place in it: Prices, B4 to B9. The words: The third is last year’s. It should be €1,240.',
  `<div style="border:1px solid var(--line);border-radius:18px;padding:18px 18px 14px"><span class="aui-chip" style="display:inline-flex;align-items:center;gap:8px">${icon('table', 16)}<b>Prices, B4 to B9</b></span><p class="aui-say" style="margin:14px 0 18px">The third is last year’s. It should be €1,240.</p><p style="display:flex;justify-content:space-between;align-items:center;margin:0">${icon('plus', 20)}${btn('Send', 'primary')}</p></div>`,
);
const CHANGE = fig(
  'Sheet Prices, B4 to B9: six prices, the third changed from €1,180 to €1,240. The total is now €5,630, it was €5,570. Undo or Keep.',
  `${sheetOf([['Frame', '€860'], ['Motor', '€2,300'], ['Belt', ['€1,180', '€1,240']], ['Guard', '€410'], ['Control', '€640'], ['Assembly', '€180']], 4)}
  <p class="aui-note" style="margin:12px 0 0">The total is now <b>€5,630</b>. It was €5,570.</p>
  ${acts(btn('Undo'), btn('Keep', 'primary'))}`,
);
const SLIDE = fig(
  'Slide 4 of 12 in the presentation: the picture of the old machine was exchanged for the new one, in the same place and size. Undo or Keep.',
  `${top('Offer Harbor &amp; Co.pptx', 'Slide 4 of 12, the picture')}
  <div style="display:grid;grid-template-columns:1.1fr 1fr;gap:18px;align-items:center;border:1px solid var(--line);border-radius:12px;padding:16px"><svg viewBox="0 0 200 120" style="display:block;width:100%;border-radius:6px;outline:3px solid #2f9e64;outline-offset:3px"><rect width="200" height="120" fill="#cfe3e6"/><path d="M0 92h200v28H0z" fill="#9db9bd"/><path d="M32 92V58h60V36h44v56z" fill="#e07a3f"/><path d="M100 46h26v16h-26z" fill="#fff"/><path d="M136 92V68h34v24z" fill="#3b5560"/><circle cx="52" cy="94" r="10" fill="#2a3a42"/><circle cx="112" cy="94" r="10" fill="#2a3a42"/><circle cx="154" cy="94" r="10" fill="#2a3a42"/></svg><p style="margin:0;font-size:15px;line-height:1.5"><b>Your new line</b><br><span style="color:var(--fg-3)">Twice as quiet<br>Half the cleaning</span></p></div>
  ${acts(btn('Undo'), btn('Keep', 'primary'))}`,
);
const VERSIONS = fig(
  'Versions of the offer: the third, from just now, with the belt at €1,240; the second, Tuesday, sent to Harbor & Co; the first, Monday. The earlier ones still open.',
  `${top('Offer Harbor &amp; Co.xlsx', 'Versions')}
  ${group({ rows: [row({ g: 'check', title: 'Version 3', sub: 'Belt €1,240', meta: 'Just now' }), row({ g: 'file', title: 'Version 2', sub: 'As it went out', meta: 'Tuesday', chev: true }), row({ g: 'file', title: 'Version 1', sub: 'First draft', meta: 'Monday', chev: true })] })}
  <p class="aui-note">Opens on any device. Workshop laptop is off.</p>`,
);
const SHARE = fig(
  'Share version 3 of the offer with Aart de Vries at Harbor & Co: can read, until 15 January. Nobody else can open it. Cancel or Send.',
  `${top('Share this offer', 'Version 3, the one you’re looking at')}
  ${group({ rows: [row({ g: 'user', title: 'Aart de Vries', sub: 'Harbor &amp; Co', meta: 'Can read' }), row({ g: 'clock', title: 'The link ends', meta: '15 January' }), row({ g: 'lock', title: 'Nobody else can open it' })] })}
  ${acts(btn('Cancel'), btn('Send', 'primary'))}`,
);

export default { 'office/open': OPEN, 'office/point': POINT, 'office/change': CHANGE, 'office/slide': SLIDE, 'office/versions': VERSIONS, 'office/share': SHARE, 'oss/sorted': SORTED, 'oss/alike': ALIKE, 'oss/stranger': STRANGER, 'oss/release': RELEASE, 'shop/admin': ADMIN, 'shop/headline': HEADLINE, 'shop/price': PRICE, 'shop/tell': TELL, 'shop/unpaid': UNPAID, 'shop/telegram': TELEGRAM };
