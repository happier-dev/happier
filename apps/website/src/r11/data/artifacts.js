// Round 12 · Artifacts (/features/artifacts).
// Product truth: apps/docs/content/docs/organize/artifacts.mdx (0.3 development), artifactsBrowserTranslations
// (page "Artifacts", Grid / List / Folders, Edit · History · Share · Copy link, "Keep what your agents make",
// "Or ask an agent to “save that as an artifact”"), the History sheet ("Versions", "Current", "Saved by agent
// session", "Accepted suggestion", "Restoring adds it as a new version. Nothing is lost.", compare through the prose
// diff viewer), passage comments that re-anchor ("This passage changed after the comment"), suggested edits
// ("Suggested edit", Before / After, Accept / Decline, Undo, Ask to redo, "Accepted · version N"; only a person who
// can edit accepts), access levels (Can read / Can use / Can edit / Admin, for people and Teams), public links
// (expiry, use limit, ask first, network off, revoke, opened-by list), HTML bundles in an opaque sandbox, and the
// Account's encryption mode (end-to-end encrypted Accounts keep Artifacts end-to-end encrypted).
import { mark as auiMark } from '../engines/aui.js';
import { reserveHTML } from '../engines/reserve.js';

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const reduced = () =>
  typeof matchMedia === 'function' &&
  matchMedia('(prefers-reduced-motion: reduce)').matches;
const SVG = (d, s = 14, w = 1.9) =>
  `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  check: SVG('<path d="M5 12.5l4.5 4.5L19 7.5"/>', 12, 2.6),
  x: SVG('<path d="M7 7l10 10M17 7L7 17"/>', 12, 2.4),
  doc: SVG(
    '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 13h6M10 17h6"/>',
    16,
  ),
  code: SVG(
    '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M11 13l-2 2 2 2M15 13l2 2-2 2"/>',
    16,
  ),
  app: SVG(
    '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 9h18M8 14l-2 2 2 2M16 14l2 2-2 2"/>',
    16,
  ),
  image: SVG(
    '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="M21 16l-5-5-9 9"/>',
    16,
  ),
  widget: SVG(
    '<rect x="3" y="4" width="8" height="7" rx="1.8"/><rect x="13" y="4" width="8" height="7" rx="1.8"/><rect x="3" y="13" width="18" height="7" rx="1.8"/>',
    16,
  ),
  globe: SVG(
    '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18"/>',
    15,
  ),
  team: SVG(
    '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c.6-3.4 3-5.4 6-5.4s5.4 2 6 5.4"/><path d="M16 4.8a3.2 3.2 0 0 1 0 6.4M18 14.8c1.6.7 2.6 2.4 3 5.2"/>',
    15,
  ),
  copy: SVG(
    '<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
    13,
  ),
  sparkle: SVG(
    '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>',
    13,
  ),
  history: SVG(
    '<path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4.6h4.6M12 8v4.5l3 2"/>',
    15,
  ),
  comment: SVG('<path d="M5 5h14v10H10l-5 4z"/>', 13),
  pencil: SVG('<path d="M4 20h4L19 9l-4-4L4 16z"/>', 13),
  lock: SVG(
    '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    13,
  ),
  eye: SVG(
    '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.6"/>',
    13,
  ),  quote: SVG(
    '<path d="M10 7H6.5A1.5 1.5 0 0 0 5 8.5V12h5zM10 12v1.5A4.5 4.5 0 0 1 5.5 18M19 7h-3.5A1.5 1.5 0 0 0 14 8.5V12h5zM19 12v1.5a4.5 4.5 0 0 1-4.5 4.5"/>',
    12,
  ),
  send: SVG('<path d="M12 19V5M6 11l6-6 6 6"/>', 14, 2.2),
};

const SAVE_ARTIFACT = { r11: 'files/save-artifact', size: [2880, 2026] };

/* ── Living document demo ───────────────────────────────────────────────────────────────────────
   A Doc as the Artifact viewer draws it (ArtifactView + ArtifactProseBody): title, the facts line ("Version N ·
   Edited … · 1 suggestion · Shared with Payments"), History and Share, then the prose itself. The collaboration
   layer sits on the page the way the Doc margin does it (docPassageMargin + ArtifactPassageThreadCard): a passage
   thread beside its passage (quote, messages, "Reply…"), and an open suggested edit painted into the text only
   while the Doc is still at the version it was based on, with Accept / Decline in its margin entry. Receipts and
   refusals use the app's strings (artifactsBrowserTranslations: proposal.*, passage.*). On a phone each margin
   entry sits under its passage. Restoring adds a new version, so an open suggestion then reads as moved on. */

const P1 =
  'Every amount the customer sees comes from the server. Clients <mark data-bdd-mark="sam">never round or re-add line items</mark>; they only display totals.';
const BEFORE = 'Round half-even at each line, using integer minor units.';
const AFTER = 'Round half-even once, on the order total, using integer minor units.';
const SUGG_DEL = 'Round half-even at each line';
const SUGG_INS = 'Round half-even once, on the order total';
const SUGG_BASE = 7;
// The words of each saved version: the opening rule, the rounding rule, and whether Refunds exists yet.
const SNAP = {
  5: { p1: 'Totals are rounded in the browser, then sent to the server.', p2: '', refunds: false },
  6: { p1: P1, p2: BEFORE, refunds: false },
  7: { p1: P1, p2: BEFORE, refunds: true },
};
const SNAP_AFTER = { p1: P1, p2: AFTER, refunds: true };
const REFUNDS = 'A refund reverses the stored total using the original prices.';
const plain = (h) => h.replace(/<[^>]+>/g, '');

const face = (who) =>
  who === 'claude'
    ? `<i class="bdd-face is-agent" aria-hidden="true">${auiMark('claude', 12)}</i>`
    : `<i class="bdd-face" aria-hidden="true">${who === 'sam' ? 'S' : 'Y'}</i>`;
const msg = (who, name, when, text) =>
  `<div class="bdd-msg">${face(who)}<div class="bdd-msg__b"><p class="bdd-msg__h"><b>${name}</b><time>${when}</time></p><p>${text}</p></div></div>`;

const initialState = () => ({
  v: 7,
  snap: SNAP[7],
  edited: '1h ago',
  // open | moved | accepted | undone | declined | asked
  sugg: 'open',
  acceptedAt: 0,
  history: false,
  compare: 0,
  versions: [
    { n: 7, how: 'Saved by you', what: 'Added the Refunds section', when: '1h ago', snap: SNAP[7] },
    { n: 6, how: 'Saved by agent session', what: 'Claude · from docs/money.md', when: 'Yesterday', snap: SNAP[6] },
    { n: 5, how: 'Saved by you', what: 'First draft', when: '2 days ago', snap: SNAP[5] },
  ],
});
// The suggestion is painted into the text only while the Doc is still at the version it was based on.
const painted = (st) => st.sugg === 'open' && st.v === SUGG_BASE;
const suggState = (st) => (st.sugg === 'open' && !painted(st) ? 'moved' : st.sugg);
const factsText = (st) =>
  [`Version ${st.v}`, `Edited ${st.edited}`, ...(painted(st) ? ['1 suggestion'] : []), 'Shared with Payments'].join(' · ');
const p2HTML = (st) =>
  painted(st) ? `<del>${SUGG_DEL}</del> <ins>${SUGG_INS}</ins>, using integer minor units.` : st.snap.p2;
const noteTail = (s, st) => {
  if (s === 'open')
    return `<div class="bdd-acts"><button type="button" class="aui-btn" data-bdd-decline>Decline</button><button type="button" class="aui-btn aui-btn--primary" data-bdd-accept>Accept</button></div>`;
  if (s === 'moved')
    return `<p class="bdd-rcpt is-warn"><span>The document changed after this suggestion. Nothing was applied.<button type="button" class="bdd-link" data-bdd-redo>Ask to redo</button></span></p>`;
  if (s === 'accepted')
    return `<p class="bdd-rcpt is-ok">${I.check}<span>You accepted the edit · now version ${st.acceptedAt}<button type="button" class="bdd-link" data-bdd-undo>Undo</button></span></p>`;
  if (s === 'undone') return `<p class="bdd-rcpt"><span>Undone · now version ${st.v}</span></p>`;
  if (s === 'declined') return `<p class="bdd-rcpt"><span>You declined the suggestion · the document didn’t change</span></p>`;
  return msg('you', 'You', 'now', 'The document changed since. Could you suggest it again on this version?');
};
// Every outcome of the suggestion, drawn invisibly under the live one, so its margin entry keeps one height through
// Accept, Decline, Undo and Ask to redo (engines/reserve.js).
const NOTE_TAILS = reserveHTML(['open', 'moved', 'accepted', 'undone', 'declined', 'asked'].map((s) => noteTail(s, { v: 9, acceptedAt: 8 })), 'div');
const noteHTML = (st) =>
  msg('claude', 'Claude suggests an edit', '12m', 'Round once, on the total, so line items can’t drift a cent apart.') +
  `<p class="bdd-based">Based on version ${SUGG_BASE}</p><div class="bdd-tail ed-reserve"><div>${noteTail(suggState(st), st)}</div>${NOTE_TAILS}</div>`;
const diffHTML = (a, b) => {
  const row = (x, y) =>
    x === y ? (y ? `<p>${plain(y)}</p>` : '') : `<p>${x ? `<del>${plain(x)}</del> ` : ''}${y ? `<ins>${plain(y)}</ins>` : ''}</p>`;
  return row(a.p1, b.p1) + row(a.p2, b.p2) + row(a.refunds ? REFUNDS : '', b.refunds ? REFUNDS : '');
};
const histHTML = (st) =>
  st.versions
    .map(
      (ver, i) => `<li${i === 0 ? ' class="is-cur"' : ''}>
  <span class="bda-hist__v">v${ver.n}</span>
  <span class="bda-hist__t"><b>${ver.how}</b><small>${esc(ver.what)} · ${ver.when}</small></span>
  ${i === 0 ? '<em>Current</em>' : `<span class="bda-hist__acts"><button type="button" class="bda-mini" data-bdd-compare="${ver.n}" aria-pressed="${st.compare === ver.n}">Compare</button><button type="button" class="bda-mini" data-bdd-restore="${ver.n}">Restore</button></span>`}
</li>`,
    )
    .join('');
const ST0 = initialState();

const DOC_HTML = `<div class="bdd" data-bdd>
  <div class="ed-plate bdd-stage" data-palette="glacier" data-disc="0.5,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
    <article class="aui bdd-win" aria-label="Checkout rounding spec, a Doc shared with the Payments team (illustration)">
      <header class="bdd-bar">
        <p class="bdd-crumb">${I.doc}<span>Artifacts</span><span aria-hidden="true">/</span><b>Payments</b></p>
        <span class="bdd-faces" role="img" aria-label="Here now: you, Sam and Claude"><i title="You">Y</i><i title="Sam">S</i><i class="is-agent" title="Claude">${auiMark('claude', 12)}</i></span>
        <button type="button" class="bdd-tool" data-bdd-history aria-pressed="false">${I.history}<span>History</span></button>
        <a class="bdd-tool is-share" href="#sharing">${I.team}<span>Share</span></a>
      </header>
      <div class="bdd-page" data-bdd-page>
        <div class="bdd-pass">
        <aside class="bdd-note bdd-histnote" data-bdd-note="hist" aria-label="Versions" hidden>
          <p class="bda-hist__h"><b>Versions</b><small>Restoring adds it as a new version. Nothing is lost.</small></p>
          <ol class="bda-hist" data-bdd-hist>${histHTML(ST0)}</ol>
          <div class="bda-cmp" data-bdd-cmp hidden></div>
        </aside>
        <h3 class="bdd-title">Checkout rounding spec</h3>
        <p class="bdd-facts" data-bdd-facts>${factsText(ST0)}</p>
        </div>
        <p class="bdd-lead">How checkout turns line items into the amount a customer pays, on the web, in the apps and through the payments API.</p>
        <h4>Money rounding</h4>
        <div class="bdd-pass">
        <aside class="bdd-note" data-bdd-note="sam" aria-label="Conversation on “never round or re-add line items”">
          <p class="bdd-q">${I.quote}<span>never round or re-add line items</span><em data-bdd-changed hidden>Changed</em></p>
          ${msg('sam', 'Sam', '2h', 'What about refunds? The code re-adds the lines.')}
          ${msg('claude', 'Claude', '1h', 'The Refunds section covers it: a refund reverses the stored total.')}
          <div class="bdd-replies" data-bdd-replies></div>
          <form class="bdd-reply" data-bdd-reply><input type="text" placeholder="Reply…" aria-label="Reply to Sam" maxlength="240" autocomplete="off"><button type="submit" class="bdd-send" aria-label="Send reply" disabled>${I.send}</button></form>
        </aside>
        <p data-bdd-p="1" data-bdd-anchor="sam">${P1}</p>
        </div>
        <div class="bdd-pass">
        <aside class="bdd-note is-sugg" data-bdd-note="claude" aria-label="Claude’s suggested edit" data-state="open">${noteHTML(ST0)}</aside>
        <p class="ed-reserve" data-bdd-p="2" data-bdd-anchor="claude"><span data-bdd-p2>${p2HTML(ST0)}</span>${reserveHTML([p2HTML(ST0), BEFORE, AFTER])}</p>
        </div>
        <div data-bdd-refunds>
          <h4>Refunds</h4>
          <p>${REFUNDS}</p>
          <ul><li>A partial refund uses the stored line amounts.</li><li>Currency conversion uses the rate saved with the order.</li></ul>
        </div>
      </div>
    </article>
    <p class="bdd-say" aria-live="polite" data-bdd-say>Claude suggested an edit. Nothing changes until someone who can edit accepts it.</p>
  </div>
</div>`;

function mountDoc(sec) {
  const root = sec.querySelector('[data-bdd]');
  if (!root) return;
  const q = (s) => root.querySelector(s);
  const page = q('[data-bdd-page]');
  const say = q('[data-bdd-say]');
  const note = q('[data-bdd-note="claude"]');
  const histBtn = q('[data-bdd-history]');
  const reply = q('[data-bdd-reply]');
  const st = initialState();
  const save = (how, what, snap) => {
    st.v += 1;
    st.snap = snap;
    st.edited = 'just now';
    st.versions.unshift({ n: st.v, how, what, when: 'just now', snap });
    st.compare = 0;
  };
  const renderDoc = () => {
    q('[data-bdd-facts]').textContent = factsText(st);
    q('[data-bdd-p="1"]').innerHTML = st.snap.p1;
    const p2 = q('[data-bdd-p="2"]');
    p2.hidden = !st.snap.p2;
    q('[data-bdd-p2]').innerHTML = p2HTML(st);
    q('[data-bdd-refunds]').hidden = !st.snap.refunds;
    q('[data-bdd-changed]').hidden = st.snap.p1 === P1;
  };
  const renderNote = () => {
    st.sugg = suggState(st);
    note.innerHTML = noteHTML(st);
    note.dataset.state = st.sugg;
  };
  const renderHist = () => {
    q('[data-bdd-hist]').innerHTML = histHTML(st);
    const box = q('[data-bdd-cmp]');
    const from = st.versions.find((ver) => ver.n === st.compare);
    box.hidden = !from;
    if (from) box.innerHTML = `<p class="bda-cmp__h">Version ${from.n} → current</p>${diffHTML(from.snap, st.snap)}`;
  };

  // Margin entries are laid out by the stylesheet (artifacts.css "margin entries"): beside their passage on wide screens,
  // under it on narrow ones, so the server HTML already has the final layout and nothing here measures or places them.

  const render = () => {
    renderDoc();
    renderNote();
    renderHist();
    histBtn.setAttribute('aria-pressed', String(st.history));
    q('[data-bdd-note="hist"]').hidden = !st.history;
    q('[data-bdd-note="sam"]').hidden = st.history;
    note.hidden = st.history;
    page.classList.toggle('is-history', st.history);
  };

  const focusNote = (id, on) => {
    q(`[data-bdd-note="${id}"]`)?.classList.toggle('is-focus', on);
    q(`[data-bdd-anchor="${id}"]`)?.classList.toggle('is-focus', on);
  };
  ['sam', 'claude'].forEach((id) => {
    const n = q(`[data-bdd-note="${id}"]`);
    n.addEventListener('pointerenter', () => focusNote(id, true));
    n.addEventListener('pointerleave', () => focusNote(id, false));
    n.addEventListener('focusin', () => focusNote(id, true));
    n.addEventListener('focusout', () => focusNote(id, false));
  });

  root.addEventListener('click', (e) => {
    const t = e.target;
    if (t.closest('[data-bdd-accept]')) {
      save('Accepted suggestion', 'Claude’s edit, accepted by you', SNAP_AFTER);
      st.sugg = 'accepted';
      st.acceptedAt = st.v;
      render();
      say.textContent = `Accepted. The spec is now version ${st.v}, and version ${st.v - 1} stays in History.`;
      q('[data-bdd-p="2"]').classList.add('is-fresh');
      return;
    }
    if (t.closest('[data-bdd-decline]')) {
      st.sugg = 'declined';
      render();
      say.textContent = 'Declined. The spec stays at version 7, and Claude sees the decision in the thread.';
      return;
    }
    if (t.closest('[data-bdd-undo]')) {
      save('Saved by you', 'Undid the accepted suggestion', SNAP[7]);
      st.sugg = 'undone';
      render();
      say.textContent = `Undone. The text is back as it was, saved as version ${st.v}.`;
      return;
    }
    if (t.closest('[data-bdd-redo]')) {
      st.sugg = 'asked';
      render();
      say.textContent = 'Asked Claude to suggest it again on the current version.';
      return;
    }
    if (t.closest('[data-bdd-history]')) {
      st.history = !st.history;
      render();
      return;
    }
    const cmp = t.closest('[data-bdd-compare]');
    if (cmp) {
      const n = Number(cmp.dataset.bddCompare);
      st.compare = st.compare === n ? 0 : n;
      renderHist();
      return;
    }
    const rs = t.closest('[data-bdd-restore]');
    if (rs) {
      const n = Number(rs.dataset.bddRestore);
      const from = st.versions.find((ver) => ver.n === n);
      save('Saved by you', `Restored version ${n}`, from.snap);
      render();
      say.textContent = `Restored version ${n} as version ${st.v}. The one before it is still in History.`;
    }
  });

  const input = reply.querySelector('input');
  const send = reply.querySelector('button');
  input.addEventListener('input', () => (send.disabled = !input.value.trim()));
  reply.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    q('[data-bdd-replies]').insertAdjacentHTML('beforeend', msg('you', 'You', 'now', esc(text)));
    input.value = '';
    send.disabled = true;
    say.textContent = 'Replied. Sam and Claude see it in the thread, and Claude can answer or suggest an edit.';
  });

  render();
}

/* ── Your library: the Artifacts browser ───────────────────────────────────────────────────────
   Mirrors ArtifactsBrowserScreen + artifactKindPresentation + artifactsBrowserTranslations: "Search artifacts"
   (titles), Kind (Documents & files · All kinds · Boards · Widgets · Prompts · Workflows · Roles · Presets ·
   Memory), Source (Saved by you · Shared with you), Grid | List | Folders, cards that show the thing itself, and
   the opened artifact beside the list on wide screens (its own page on a phone) with Edit · History · Share.
   Provenance labels: "Saved by you", "Shared with you", "From <file>", "Saved by agent session". Folders are
   personal ("Folders are yours alone…"). */

const K = {
  document: ['Document', '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 13h6M10 17h6"/>'],
  code: ['TypeScript', '<path d="M8.5 8L4 12l4.5 4M15.5 8l4.5 4-4.5 4"/>'],
  pdf: ['PDF', '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/>'],
  image: ['Image', '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="M21 16l-5-5-9 9"/>'],
  board: ['Board', '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>'],
  widget: ['Widget', '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="17" height="7" rx="1.5"/>'],
  prompt: ['Prompt', '<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H10v16H5.5A1.5 1.5 0 0 1 4 18.5zM14 4h4.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H14z"/>'],
  workflow: ['Workflow', '<circle cx="6" cy="6" r="2.2"/><circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="12" r="2.2"/><path d="M8.2 6H12a2 2 0 0 1 2 2v2.4M8.2 18H12a2 2 0 0 0 2-2v-2.4M14 12h1.8"/>'],
  role: ['Role', '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c.6-3.4 3-5.4 6-5.4s5.4 2 6 5.4"/><path d="M16 4.8a3.2 3.2 0 0 1 0 6.4M18 14.8c1.6.7 2.6 2.4 3 5.2"/>'],
  memory: ['Memory', '<path d="M7 3.5h10v17l-5-3.6-5 3.6z"/>'],
  launch: ['Preset', '<circle cx="12" cy="8" r="3.4"/><path d="M5 20.5c.8-3.8 3.6-6 7-6s6.2 2.2 7 6"/>'],
};
const kIcon = (k, s = 15) => SVG(K[k][1], s, 1.7);
// Documents & files is the browser's home filter; the rest are its Kind choices.
const LIB_KINDS = [
  ['home', 'Documents & files'],
  ['all', 'All kinds'],
  ['board', 'Boards'],
  ['widget', 'Widgets'],
  ['prompt', 'Prompts'],
  ['workflow', 'Workflows'],
  ['role', 'Roles'],
  ['launch', 'Presets'],
  ['memory', 'Memory'],
];
const HOME_KINDS = ['document', 'code', 'pdf', 'image', 'memory'];
const LIB = [
  { id: 'spec', k: 'document', t: 'Checkout rounding spec', src: 'you', prov: 'Saved by you', when: '1h ago', size: '14 KB', folder: 'Payments' },
  { id: 'runbook', k: 'document', t: 'Payment retries runbook', src: 'shared', prov: 'Shared with you · Support', when: '3h ago', size: '22 KB', folder: 'Runbooks' },
  { id: 'review', k: 'widget', t: 'Review · server-side rounding', src: 'you', prov: 'Saved by agent session', when: '2 hours ago', size: '41 KB', folder: 'Payments' },
  { id: 'round', k: 'code', t: 'round.ts', src: 'you', prov: 'From src/cart/round.ts', when: '3 hours ago', size: '2 KB', folder: 'Payments' },
  { id: 'board', k: 'board', t: 'Payments', src: 'shared', prov: 'Shared with you · Payments', when: 'Yesterday', size: '6 KB', folder: 'Payments' },
  { id: 'pdf', k: 'pdf', t: 'Q3 invoices.pdf', src: 'you', prov: 'From finance/q3-invoices.pdf', when: 'Yesterday', size: '1.2 MB', folder: 'Runbooks' },
  { id: 'flow', k: 'image', t: 'checkout-flow.png', src: 'you', prov: 'Saved by agent session', when: '2 days ago', size: '340 KB', folder: null },
  { id: 'prompt', k: 'prompt', t: 'Release reviewer', src: 'you', prov: 'Saved by you', when: '3 days ago', size: '3 KB', folder: null },
  { id: 'wf', k: 'workflow', t: 'Nightly dependency check', src: 'shared', prov: 'Shared with you · Platform', when: 'Last week', size: '5 KB', folder: null },
  { id: 'role', k: 'role', t: 'Security reviewer', src: 'shared', prov: 'Shared with you · Platform', when: 'Last week', size: '2 KB', folder: null },
  { id: 'mem', k: 'memory', t: 'Payments conventions', src: 'you', prov: 'Saved by agent session', when: 'Last week', size: '4 KB', folder: 'Payments' },
  { id: 'lp', k: 'launch', t: 'Codex on build-vps', src: 'you', prov: 'Saved by you', when: '2 weeks ago', size: '1 KB', folder: null },
];
const OPEN_LABEL = { prompt: 'Open prompt', workflow: 'Open workflow', role: 'Open role', launch: 'Open preset', memory: 'Open memory', board: 'Open board', widget: 'Open widget' };

/* What each card shows: the thing itself, small. */
const lines = (n, cls = '') => Array.from({ length: n }, (_, i) => `<i class="bab-ln${cls}" style="--w:${[92, 78, 86, 64, 88, 70][i % 6]}%"></i>`).join('');
const CODE_LINES = [
  '<span class="c-k">export function</span> <span class="c-f">roundTotal</span>(cents) {',
  '  <span class="c-k">return</span> Math.<span class="c-f">round</span>(cents);',
  '}',
  '<span class="c-c">// half-even, once, on the server</span>',
];
const prevHTML = (it) => {
  switch (it.k) {
    case 'document':
      return it.id === 'spec'
        ? `<div class="bab-pv bab-pv--doc"><b>Money rounding</b><p>Every amount the customer sees comes from the server.</p>${lines(3)}</div>`
        : `<div class="bab-pv bab-pv--doc"><b>1. Retry states</b><p>Checkout shows one of three states while a payment is retried.</p>${lines(3)}</div>`;
    case 'code':
      return `<div class="bab-pv bab-pv--code"><code>${CODE_LINES.join('<br>')}</code></div>`;
    case 'widget':
      return `<div class="bab-pv bab-pv--app"><span class="bab-pv__stats"><b>142/142</b><b>6 files</b><b>88%</b></span><span class="bab-pv__bars">${[40, 72, 55, 90, 64, 80, 48].map((h) => `<i style="--h:${h}%"></i>`).join('')}</span></div>`;
    case 'board':
      return `<div class="bab-pv bab-pv--board">${[3, 2, 2, 1].map((n, c) => `<span class="${c === 0 ? 'is-attn' : ''}">${'<i></i>'.repeat(n)}</span>`).join('')}</div>`;
    case 'pdf':
      return `<div class="bab-pv bab-pv--pdf"><span class="bab-page"><b>Invoice summary</b>${lines(4)}<em>1 / 4</em></span></div>`;
    case 'image':
      return `<div class="bab-pv bab-pv--img"><svg viewBox="0 0 160 70" aria-hidden="true"><rect x="4" y="25" width="38" height="20" rx="6"/><path d="M42 35h16"/><path d="M58 35l12-12 12 12-12 12z"/><path d="M82 35h14"/><rect x="96" y="12" width="56" height="18" rx="6"/><rect x="96" y="40" width="56" height="18" rx="6"/></svg></div>`;
    case 'prompt':
      return `<div class="bab-pv bab-pv--prose"><p>Review this diff like a careful senior engineer. Check money handling, retries and tests first.</p></div>`;
    case 'workflow':
      return `<div class="bab-pv bab-pv--wf"><svg viewBox="0 0 160 60" aria-hidden="true"><rect x="4" y="20" width="36" height="20" rx="6"/><rect x="62" y="6" width="36" height="20" rx="6"/><rect x="62" y="34" width="36" height="20" rx="6"/><rect x="120" y="20" width="36" height="20" rx="6"/><path d="M40 30c10 0 10-14 22-14M40 30c10 0 10 14 22 14M98 16c12 0 10 14 22 14M98 44c12 0 10-14 22-14"/></svg></div>`;
    case 'role':
      return `<div class="bab-pv bab-pv--prose"><p><b>Reads every diff for secrets, auth and injection.</b> Can comment, never pushes.</p></div>`;
    case 'memory':
      return `<div class="bab-pv bab-pv--prose"><ul><li>Money is integer minor units</li><li>Round once, server side</li><li>Retries reuse the key</li></ul></div>`;
    case 'launch':
      return `<div class="bab-pv bab-pv--facts"><span><small>Agent</small>Codex</span><span><small>Machine</small>build-vps</span><span><small>Checkout</small>New worktree</span></div>`;
    default:
      return '';
  }
};
const factHTML = (it) => `<span class="bab-fact">${kIcon(it.k, 13)}${esc(K[it.k][0])} · ${esc(it.when)}</span>`;
const cardHTMLLib = (it, on) => `<li><button type="button" class="bab-card${on ? ' is-on' : ''}" data-bab-open="${it.id}" aria-pressed="${on}">
  ${prevHTML(it)}
  <span class="bab-card__t">${esc(it.t)}</span>
  ${factHTML(it)}
  <span class="bab-prov">${esc(it.prov)}</span>
</button></li>`;
const rowHTMLLib = (it, on) => `<li><button type="button" class="bab-row${on ? ' is-on' : ''}" data-bab-open="${it.id}" aria-pressed="${on}">
  <span class="bab-row__g">${kIcon(it.k)}</span>
  <span class="bab-row__t"><b>${esc(it.t)}</b><small>${esc(it.prov)}</small></span>
  <span class="bab-row__k">${esc(K[it.k][0])}</span>
  <span class="bab-row__m">${esc(it.when)}</span>
  <span class="bab-row__m">${esc(it.size)}</span>
</button></li>`;
const CHEV = SVG('<path d="M9 6l6 6-6 6"/>', 12, 2.2);
const FOLDER = SVG('<path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4.2l2 2.2H19a1.5 1.5 0 0 1 1.5 1.5v8.3A1.5 1.5 0 0 1 19 19.5H5A1.5 1.5 0 0 1 3.5 18z"/>', 15, 1.7);
const foldersHTML = (items, openId) => {
  const groups = ['Payments', 'Runbooks'];
  const tree = groups
    .map((g) => {
      const kids = items.filter((it) => it.folder === g);
      return `<li class="bab-fold"><p class="bab-fold__h"><span class="bab-fold__chev">${CHEV}</span>${FOLDER}<b>${g}</b><small>${kids.length}</small></p>
      <ul>${kids.map((it) => rowHTMLLib(it, it.id === openId)).join('') || '<li class="bab-empty">Empty</li>'}</ul></li>`;
    })
    .join('');
  const loose = items.filter((it) => !it.folder);
  return `<ul class="bab-tree">${tree}${loose.map((it) => rowHTMLLib(it, it.id === openId)).join('')}</ul>
  <p class="bab-hint">${SVG('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>', 12, 2)}Folders are yours alone. Filing something never changes it for the people it’s shared with.</p>`;
};

/* The opened artifact: its viewer and its actions. */
const viewerHTML = (it) => {
  switch (it.k) {
    case 'document':
      return it.id === 'spec'
        ? `<div class="bab-v bab-v--prose"><h5>Money rounding</h5><p>Every amount the customer sees comes from the server. Clients never round or re-add line items; they only display totals.</p><p>Round half-even once, on the order total, using integer minor units.</p><h5>Refunds</h5><p>${REFUNDS}</p></div>`
        : `<div class="bab-v bab-v--prose"><h5>1. Retry states</h5><p>Checkout shows one of three states while a payment is retried: <b>Pending</b>, <b>Retrying</b> and <b>Settled</b>.</p><h5>2. What to tell the customer</h5><p>Nothing was charged twice. A retry reuses the first attempt’s key.</p></div>`;
    case 'code':
      return `<div class="bab-v bab-v--code"><ol>${CODE_LINES.map((l) => `<li><code>${l}</code></li>`).join('')}<li><code></code></li><li><code><span class="c-k">export const</span> <span class="c-f">sumLines</span> = (xs) =&gt;</code></li><li><code>  <span class="c-f">roundTotal</span>(xs.<span class="c-f">reduce</span>((a, b) =&gt; a + b, 0));</code></li></ol></div>`;
    case 'widget':
      return `<div class="bab-v bab-v--app"><div class="bab-frame"><span class="bab-pv__stats"><b>Tests 142 / 142</b><b>Changed 6 files</b><b>Coverage 88.4%</b></span><span class="bab-pv__bars">${[40, 72, 55, 90, 64, 80, 48, 70, 58].map((h) => `<i style="--h:${h}%"></i>`).join('')}</span></div><p class="bab-sand">${I.lock}Opens in a sandbox with no sign-in. Network off.</p></div>`;
    case 'board':
      return `<div class="bab-v bab-v--board">${[['Needs you', 2], ['Working', 3], ['Finished', 2]].map(([h, n], c) => `<div class="${c === 0 ? 'is-attn' : ''}"><small>${h} · ${n}</small>${'<i></i>'.repeat(n)}</div>`).join('')}</div>`;
    case 'pdf':
      return `<div class="bab-v bab-v--pdf"><p class="bab-v__bar"><span>Page 1 of 4</span><span class="bab-zoom"><b>−</b>100%<b>+</b></span></p><span class="bab-page bab-page--big"><b>Invoice summary · Q3</b>${lines(6)}</span></div>`;
    case 'image':
      return `<div class="bab-v bab-v--img">${prevHTML(it)}<p class="bab-v__bar"><span>1600 × 700</span><span>View full screen · Download</span></p></div>`;
    default:
      return `<div class="bab-v bab-v--prose">${prevHTML(it)}</div>`;
  }
};
const paneHTML = (it) => {
  const doc = it.k === 'document';
  return `<div class="bab-pane__head">
    <button type="button" class="bab-back" data-bab-back>${SVG('<path d="M15 6l-6 6 6 6"/>', 14, 2.2)}Artifacts</button>
    <span class="bab-pane__g">${kIcon(it.k, 17)}</span>
    <span class="bab-pane__t"><b>${esc(it.t)}</b><small>${esc(K[it.k][0])} · ${esc(it.prov)}</small></span>
  </div>
  <div class="bab-pane__acts">${doc ? `<span class="bda-mini">${I.pencil}Edit</span>` : ''}<span class="bda-mini">${I.history}History</span><span class="bda-mini">${I.team}Share</span>${OPEN_LABEL[it.k] ? `<span class="bda-mini">${OPEN_LABEL[it.k]}</span>` : ''}</div>
  ${viewerHTML(it)}
  ${it.prov === 'Saved by agent session' ? `<p class="bab-from">${I.sparkle}Saved from <b>Move cart totals to server-side rounding</b> · Open session</p>` : ''}`;
};

const libFilter = (st) =>
  LIB.filter((it) => {
    if (st.kind === 'home' && !HOME_KINDS.includes(it.k)) return false;
    if (st.kind !== 'home' && st.kind !== 'all' && it.k !== st.kind) return false;
    if (st.src !== 'any' && it.src !== st.src) return false;
    if (st.q && !it.t.toLowerCase().includes(st.q.toLowerCase())) return false;
    return true;
  });
const libBodyHTML = (st) => {
  const items = libFilter(st);
  if (!items.length) return `<p class="bab-none">No artifacts match “${esc(st.q || LIB_KINDS.find(([k]) => k === st.kind)[1])}”</p>`;
  if (st.view === 'list') return `<ul class="bab-list">${items.map((it) => rowHTMLLib(it, it.id === st.open)).join('')}</ul>`;
  if (st.view === 'folders') return foldersHTML(items, st.open);
  return `<ul class="bab-grid">${items.map((it) => cardHTMLLib(it, it.id === st.open)).join('')}</ul>`;
};
const LIB_INIT = { kind: 'all', src: 'any', view: 'grid', q: '', open: 'spec' };
/* The list area keeps the height of the opening grid, every kind (engines/reserve.js), so filtering or searching never
   resizes the window or moves the page; a longer List or Folders view scrolls inside it, as in the app (artifacts.css). */
const LIB_RESERVE = reserveHTML([libBodyHTML({ ...LIB_INIT, open: null })], 'div');
const LIB_HTML = `<div class="bab" data-bab data-open="1">
  <div class="ed-plate bab-stage" data-palette="glacier" data-disc="0.5,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
    <div class="bab-win bx-glass">
      <div class="bab-head">
        <span class="bab-head__t"><b>Artifacts</b><small>What you and your agents saved, ready to read, reuse and share.</small></span>
        <span class="bab-head__m">3 recently saved</span>
        <span class="bx-btn bab-new">New document</span>
      </div>
      <div class="bab-tools">
        <label class="bab-search">${SVG('<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4-4"/>', 14, 2)}<span class="bx-sr">Search artifacts</span><input type="search" placeholder="Search artifacts" autocomplete="off" data-bab-q></label>
        <div class="bab-src" role="group" aria-label="Source">
          <button type="button" class="bab-chip" aria-pressed="false" data-bab-src="you">Saved by you</button>
          <button type="button" class="bab-chip" aria-pressed="false" data-bab-src="shared">Shared with you</button>
        </div>
        <span class="bab-sort">Recently updated${SVG('<path d="M8 10l4 4 4-4"/>', 12, 2.2)}</span>
        <div class="bx-seg bab-view" role="radiogroup" aria-label="View">
          <button type="button" role="radio" aria-checked="true" data-bab-view="grid">Grid</button>
          <button type="button" role="radio" aria-checked="false" data-bab-view="list">List</button>
          <button type="button" role="radio" aria-checked="false" data-bab-view="folders">Folders</button>
        </div>
      </div>
      <div class="bab-kinds" role="radiogroup" aria-label="Kind">${LIB_KINDS.map(([k, l]) => `<button type="button" role="radio" class="bab-chip" aria-checked="${k === LIB_INIT.kind}" data-bab-kind="${k}">${l}</button>`).join('')}</div>
      <div class="bab-split">
        <div class="bab-body ed-reserve"><div class="bab-list-live" data-bab-body>${libBodyHTML(LIB_INIT)}</div>${LIB_RESERVE}</div>
        <aside class="bab-pane" data-bab-pane aria-label="Opened artifact">${paneHTML(LIB[0])}</aside>
      </div>
    </div>
  </div>
</div>`;

function mountLibrary(sec) {
  const root = sec.querySelector('[data-bab]');
  if (!root) return;
  const st = { ...LIB_INIT };
  const body = root.querySelector('[data-bab-body]');
  const pane = root.querySelector('[data-bab-pane]');
  const radio = (attr, val) =>
    root.querySelectorAll(`[${attr}]`).forEach((b) => b.setAttribute('aria-checked', String(b.getAttribute(attr) === val)));
  const render = () => {
    body.innerHTML = libBodyHTML(st);
    const it = LIB.find((x) => x.id === st.open);
    root.dataset.open = it ? '1' : '';
    if (it) pane.innerHTML = paneHTML(it);
  };
  root.addEventListener('click', (e) => {
    const t = e.target.closest('[data-bab-open],[data-bab-kind],[data-bab-src],[data-bab-view],[data-bab-back]');
    if (!t) return;
    if (t.dataset.babOpen) { st.open = t.dataset.babOpen; root.dataset.page = '1'; }
    else if (t.dataset.babKind) { st.kind = t.dataset.babKind; radio('data-bab-kind', st.kind); }
    else if (t.dataset.babSrc) { st.src = st.src === t.dataset.babSrc ? 'any' : t.dataset.babSrc; root.querySelectorAll('[data-bab-src]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.babSrc === st.src))); }
    else if (t.dataset.babView) { st.view = t.dataset.babView; radio('data-bab-view', st.view); }
    else if (t.hasAttribute('data-bab-back')) { root.dataset.page = ''; return; }
    render();
  });
  root.querySelector('[data-bab-q]')?.addEventListener('input', (e) => {
    st.q = e.target.value.trim();
    render();
  });
}

/* ── Where they come from: three save paths, drawn as the real controls ───────────────────────── */

const SAVE_SESSION = `<div class="bas bx-glass">
  <p class="bas-bar"><canvas data-mark="claude" data-size="14" aria-hidden="true"></canvas><b>Move cart totals to server-side rounding</b><small>Claude Code · shop-web</small></p>
  <div class="bas-feed">
    <p class="bas-you">Save that rounding plan as an artifact for the Payments team.</p>
    <p class="bas-by">Claude Code</p>
    <p class="bas-tool">${I.check}<span>Saved artifact</span><b>Checkout rounding spec</b></p>
    <p class="bas-agent">Saved as <b>Checkout rounding spec</b> and shared with Payments. It keeps every version, so later edits are one Restore away.</p>
    <div class="bas-card"><span class="bab-pane__g">${kIcon('document', 16)}</span><span><b>Checkout rounding spec</b><small>Document · Saved by agent session · Version 1</small></span><span class="bda-mini">Open</span></div>
  </div>
</div>`;
const SAVE_FILE = `<div class="bas bx-glass">
  <p class="bas-bar">${FOLDER}<b>shop-web</b><small>docs</small></p>
  <ul class="bas-files">
    <li>${kIcon('document', 14)}money.md</li>
    <li class="is-on">${kIcon('document', 14)}rounding.md
      <span class="bas-menu" role="menu" aria-label="File actions"><span>Copy path</span><span>Copy Happier link</span><span>Attach to message</span><span class="is-hi">${I.copy}Save as Artifact…</span></span>
    </li>
    <li>${kIcon('document', 14)}refunds.md</li>
    <li>${kIcon('pdf', 14)}q3-invoices.pdf</li>
  </ul>
  <p class="bas-note">${I.check}A copy you can share and comment on. The file on disk stays as it is.</p>
</div>`;
const SAVE_VISUAL = `<div class="bas bx-glass">
  <p class="bas-bar">${I.sparkle}<b>Review · server-side rounding</b><small>Interactive · built by Claude</small></p>
  <div class="bas-vis"><span class="bab-pv__stats"><b>142/142</b><b>6 files</b><b>88.4%</b></span><span class="bab-pv__bars">${[40, 72, 55, 90, 64, 80, 48, 70].map((h) => `<i style="--h:${h}%"></i>`).join('')}</span>
    <span class="bas-menu bas-menu--vis" role="menu" aria-label="Visual actions"><span class="is-hi">${I.copy}Save as Artifact…</span><span>Save as your widget…</span><span>Copy to another session…</span><span>Share link…</span><span>Pin to board</span></span>
  </div>
  <p class="bas-note">${I.check}Each copy is its own: change one and the others stay as they were.</p>
</div>`;

/* ── Public links: the real options, nothing more ──────────────────────────────────────────────── */

export const PUBLIC_LINK = `<div class="bal bx-glass">
  <p class="bal-h"><span class="bda-av is-globe">${I.globe}</span><span><b>Public link</b><small>Checkout rounding spec · read-only</small></span><span class="bal-on" aria-hidden="true"></span></p>
  <div class="bal-url"><code>happier.dev/a/7f3kq2</code><span class="bda-mini">${I.copy}Copy</span><span class="bda-mini">QR code</span></div>
  <dl class="bal-rows">
    <div><dt>Who can open it</dt><dd><span class="bal-seg"><b>Anyone with the link</b><span>Signed-in viewers</span></span></dd></div>
    <div><dt>Expires</dt><dd><span class="bal-seg"><b>7 days</b><span>30 days</span><span>Never</span></span></dd></div>
    <div><dt>Opens</dt><dd><span class="bal-seg"><span>Unlimited</span><b>10</b><span>50</span></span></dd></div>
    <div><dt>Require consent</dt><dd><span class="bal-sw is-on" aria-hidden="true"></span></dd></div>
    <div><dt>Disable network access</dt><dd><span class="bal-sw is-on" aria-hidden="true"></span></dd></div>
  </dl>
  <p class="bal-act">${I.eye}<b>Opened 3 of 10 times</b><small>Last opened 2h ago</small><span class="bda-mini">Activity</span></p>
  <p class="bal-foot"><span class="bda-mini">Turn off</span><small>Turning it off stops the link at once. You can make a new one any time.</small></p>
</div>`;

/* ── R21 · Public previews where clients comment without signing up ─────────────────────────────────────────────────
   Owner ruling 2026-12-07: client comments without sign-up are presented for Designs, Workflow maps and Markdown
   documents. One idea: the owner's Share sheet and the signed-out preview it produces, where a client comments on a
   Markdown spec. Opens on the client view; the owner's controls are one tap away. Both views share one cell. */
const PL_OWNER = `<div class="bal bx-glass">
  <p class="bal-h"><span class="bda-av is-globe">${I.globe}</span><span><b>Public link</b><small>Checkout rounding spec · Markdown</small></span><span class="bal-on" aria-hidden="true"></span></p>
  <div class="bal-url"><code>happier.dev/a/7f3kq2</code><span class="bda-mini">${I.copy}Copy</span></div>
  <dl class="bal-rows">
    <div><dt>Allow comments</dt><dd><span class="bal-sw is-on" aria-hidden="true"></span></dd></div>
    <div><dt>Expires</dt><dd><span class="bal-seg"><b>7 days</b><span>30 days</span><span>Never</span></span></dd></div>
    <div><dt>Require consent</dt><dd><span class="bal-sw is-on" aria-hidden="true"></span></dd></div>
  </dl>
  <p class="bal-act">${I.comment}<b>2 client comments</b><small>Newest 20 min ago</small><span class="bda-mini">Open</span></p>
  <p class="bal-foot"><span class="bda-mini">Turn off</span><small>Turning it off stops the link at once.</small></p>
</div>`;
const PL_CLIENT = `<div class="bal bx-glass bpc" data-bpc data-sent="false">
  <p class="bpc__url">${I.globe}<code>happier.dev/a/7f3kq2</code><span>No account needed</span></p>
  <div class="bpc__doc">
    <b class="bpc__h">Checkout rounding spec</b>
    <p>Prices are stored in cents. The server rounds each line item once, half up, before tax is added.</p>
    <p><mark>Refunds use the amount that was charged</mark>, so a partial refund never creates a new rounding difference.</p>
  </div>
  <div class="bpc__form">
    <p class="bpc__as"><i>S</i><b>Sam</b><small>Guest · Acme</small></p>
    <p class="bpc__in">Should partial refunds show the rounding on the receipt?</p>
    <p class="bpc__acts ed-reserve"><span data-bpc-done>Comments go to the owner in Happier.</span><span class="ed-ghost" aria-hidden="true">Sent. Replies appear on this link.</span><button type="button" class="bda-mini bpc__send" data-bpc-send>Comment</button></p>
  </div>
</div>`;
const PUBLIC_LINK_TABS = `<div class="bpl" data-bpl data-view="client">
  <div class="ed-seg" role="radiogroup" aria-label="Whose view">
    <button type="button" role="radio" aria-checked="false" data-bpl-go="owner">Owner view</button>
    <button type="button" role="radio" aria-checked="true" data-bpl-go="client">Client view</button>
  </div>
  <div class="bpl__stack">
    <div class="bpl__p" data-bpl-p="owner" inert>${PL_OWNER}</div>
    <div class="bpl__p" data-bpl-p="client">${PL_CLIENT}</div>
  </div>
</div>`;

function mountPublicLink(sec) {
  const root = sec.querySelector('[data-bpl]');
  if (!root) return;
  const btns = [...root.querySelectorAll('[data-bpl-go]')];
  btns.forEach((b) =>
    b.addEventListener('click', () => {
      btns.forEach((x) => x.setAttribute('aria-checked', String(x === b)));
      root.dataset.view = b.dataset.bplGo;
      root.querySelectorAll('[data-bpl-p]').forEach((p) => (p.inert = p.dataset.bplP !== b.dataset.bplGo));
    }),
  );
  const card = root.querySelector('[data-bpc]');
  const done = root.querySelector('[data-bpc-done]');
  root.querySelector('[data-bpc-send]')?.addEventListener('click', (e) => {
    card.dataset.sent = 'true';
    e.currentTarget.disabled = true;
    if (done) done.textContent = 'Sent. Replies appear on this link.';
  });
}

/* ── Agents work with Artifacts through Actions ───────────────────────────────────────────────── */

export const AGENT_TOOLS = `<div class="bas bx-glass">
  <p class="bas-bar"><canvas data-mark="claude" data-size="14" aria-hidden="true"></canvas><b>Fix the refunds section</b><small>Claude Code · shop-web</small></p>
  <div class="bas-feed">
    <p class="bas-you">Sam left a comment on the rounding spec about refunds. Can you sort it out?</p>
    <p class="bas-tool">${I.check}<span>Searched artifacts</span><b>“rounding”</b><small>1 match</small></p>
    <p class="bas-tool">${I.check}<span>Read</span><b>Checkout rounding spec</b><small>Version 7</small></p>
    <p class="bas-tool">${I.check}<span>Replied to</span><b>Sam’s comment</b></p>
    <p class="bas-tool is-wait">${I.pencil}<span>Suggested an edit</span><b>Refunds</b><small>Waiting for someone who can edit</small></p>
    <p class="bas-agent">I replied to Sam and suggested a clearer refunds rule. It lands when you or Sam accept it.</p>
  </div>
</div>`;

/* ── Page ───────────────────────────────────────────────────────────────────────────────────── */

export default {
  hero: {
    layout: 'center',
    title: 'Keep what your agents make, and share it safely',
    lede: 'Save a spec, a report or an app an agent built as an Artifact. Comment on any passage, accept the edits an agent suggests, go back to any version, and share it with your Team or a read-only public link.',
    desk: {
      ...SAVE_ARTIFACT,
      crop: [1462, 142, 1356, 700],
      alt: 'A Payments retries runbook open as an Artifact: revision 14, one suggestion and three comments, with a highlighted passage and a suggested change shown as a strike-through and its replacement.',
    },
    cap: 'A living runbook with a suggested edit waiting and comments on its passages.',
  },
  sections: [
    {
      type: 'ecosystem',
      id: 'kinds',
      label: 'One library for everything worth keeping',
      items: [
        { icon: 'file', label: 'Documents' },
        { icon: 'palette', label: 'Designs' },
        { icon: 'terminal', label: 'Code' },
        { icon: 'image', label: 'PDFs and images' },
        { icon: 'apps', label: 'Agent-built apps' },
        { icon: 'gauge', label: 'Boards' },
        { icon: 'pulse', label: 'Widgets' },
        { icon: 'chat', label: 'Prompts' },
        { icon: 'workflow', label: 'Workflows' },
        { icon: 'team', label: 'Roles' },
        { icon: 'bookmark', label: 'Memory' },
        { icon: 'rocket', label: 'Presets' },
        { icon: 'folder', label: 'Your folders' },
      ],
    },
    {
      type: 'custom',
      id: 'library',
      eyebrow: 'YOUR LIBRARY',
      title: 'Find anything you or your agents saved',
      lede: 'Specs, code, PDFs, boards, widgets, prompts, workflows and roles sit in one library. Filter by kind or by who saved it, switch between Grid, List and Folders, and open any of them beside the list. Every control below works.',
      html: LIB_HTML,
      mount: mountLibrary,
    },
    {
      type: 'custom',
      id: 'living-doc',
      eyebrow: 'TRY IT',
      title: 'Work on one document with your team and your agents',
      lede: 'Sam comments on a passage and Claude suggests a fix right in the text. You decide: accept it and the spec moves to a new version, reply and the thread grows, and History keeps every version one Restore away.',
      html: DOC_HTML,
      mount: mountDoc,
    },
    {
      type: 'tabs',
      id: 'sources',
      eyebrow: 'WHERE THEY COME FROM',
      title: 'Save from a chat, a file or anything an agent built',
      railLabel: 'Ways to save an Artifact',
      items: [
        {
          id: 'session',
          icon: 'chat',
          label: 'From a session',
          title: 'Ask the agent to keep it',
          text: 'Say “save that as an artifact” and the plan, report or app lands in your Artifacts, named and versioned. The agent can share it with a Team in the same step.',
          points: ['Saved by agent session, so you can always get back to the chat it came from', 'Every later save adds a version'],
          pic: { html: SAVE_SESSION, ar: 1.15, w: 560 },
          cap: 'A plan saved from the chat that produced it.',
        },
        {
          id: 'file',
          icon: 'file',
          label: 'From a file',
          title: 'Save any file from your machines',
          text: 'Save as Artifact in <a href="/features/files">Files</a> copies a workspace file into your library, so people can read it on any device and comment on it without access to the machine. The file on disk stays as it is.',
          points: ['Markdown, code, PDFs and images', 'The copy remembers which file it came from'],
          pic: { html: SAVE_FILE, ar: 1.15, w: 560 },
          cap: 'The file menu in Files, with Save as Artifact.',
        },
        {
          id: 'visual',
          icon: 'apps',
          label: 'From a visual',
          title: 'Keep what an agent drew',
          text: 'Any chart, table or HTML app an agent posts in a session can be saved as an Artifact, saved as your own <a href="/features/boards">widget</a>, copied into another session or shared by link. Each copy is independent.',
          points: ['Put a saved widget on Home, a Project or a board', 'The session keeps its own visual'],
          pic: { html: SAVE_VISUAL, ar: 1.15, w: 560 },
          cap: 'The menu on an agent-built visual.',
        },
      ],
    },
    {
      type: 'spotlights',
      id: 'agents-and-links',
      label: 'Agents and Artifacts',
      items: [
        {
          id: 'agents',
          eyebrow: 'AGENTS',
          title: 'Agents read, file and suggest; you decide',
          text: 'Agents use the same Artifact Actions as the app: search, read, save, file into folders, reply to comments and suggest edits. In a text draft, Side Chat revises a passage in place with one-click Undo. A suggestion waits for someone who can edit; an agent never accepts its own change.',
          points: ['About thirty Artifact Actions, also in the CLI and over MCP', 'Mention an agent in a comment to get an answer or a suggested edit', 'If the document changed meanwhile, nothing is applied'],
          pic: { html: AGENT_TOOLS, ar: 1.05, w: 560 },
          cap: 'An agent answers a comment and suggests an edit. It lands when a person accepts it.',
        },
      ],
    },
    {
      type: 'custom',
      id: 'public-link',
      label: 'Public previews where clients comment without signing up',
      html: `<div class="ed-spot ed-spot--flip bpl-split"><div class="ed-spot__text" data-quiet><p class="ed-eyebrow">PUBLIC LINKS</p><h3 id="public-link-h">Public links clients comment on, no sign-up</h3><p>Share an eligible Design, Workflow map, Markdown document, HTML bundle or file as a public link. When link comments are enabled, clients comment and react without an account; Design comments pin a point, Markdown comments attach to text, and Workflow, HTML and file feedback is link-scoped. You reply in Happier or ask an agent to draft a revision, and every change stays yours to make. Links can expire, cap opens, ask for consent and turn off in one click, served from your Home or Happier Cloud.</p><ul class="ed-spot__pts"><li>Works for Designs (frozen snapshots with same-link republish), Workflow maps (portable snapshots with same-link updates), Markdown documents, HTML and files</li><li>When enabled on the link, clients comment and react without signing up; your replies appear on the same link</li><li>Expiry (7 days, 30 days, or never), open limits, consent gates, and one-click revocation</li></ul><a class="ed-quiet" href="/features/design#reviews">See Design client previews <span class="arrow" aria-hidden="true">→</span></a></div><figure class="ed-spot__fig"><div class="ed-plate ed-spot__stage" data-palette="glacier" data-disc="0.5,0.2,1"><canvas class="art" aria-hidden="true"></canvas><div class="ed-spot__pic">${PUBLIC_LINK_TABS}</div></div><figcaption class="ed-cap"><span>A client comments on a Markdown spec without an account; the owner’s Share sheet is one tap away.</span></figcaption></figure></div>`,
      mount: mountPublicLink,
    },
    {
      type: 'gets',
      id: 'sharing',
      eyebrow: 'SHARING & SAFETY',
      title: 'Share widely, keep control',
      items: [
        {
          icon: 'team',
          title: 'People and Teams, each at their own level',
          text: 'Can read, Can edit or Admin for a document; Can use for a reusable widget or app. Change it or take it away at any time.',
          href: '/features/teams',
        },
        {
          icon: 'browser',
          title: 'Public links with limits',
          text: 'Read-only links that can expire, stop after a number of opens, or ask for consent first. See how often each was opened and turn it off in a click.',
          href: '#public-link',
        },
        {
          icon: 'lock',
          title: 'Apps run walled off',
          text: 'A shared HTML app runs in a sandbox with no sign-in and, unless it asks, no network.',
        },
        {
          icon: 'key',
          title: 'People decide, agents suggest',
          text: 'An agent can suggest edits and reply to comments. Only someone who can edit accepts a change.',
        },
        {
          icon: 'clock',
          title: 'Nothing is lost',
          text: 'Every save is a version. Restoring adds a new version on top, and two people saving at once get a clear notice instead of an overwrite.',
        },
        {
          icon: 'bookmark',
          title: 'Attach to Project Context',
          text: 'Attach an eligible document to Project Context. Its existing access rules still apply.',
          href: '/features/sessions',
        },
        {
          icon: 'check',
          title: 'End-to-end encrypted',
          text: 'On an end-to-end encrypted Account, Artifacts are encrypted on your device before they are saved.',
          href: '/features/teams',
        },
      ],
    },
    {
      type: 'faq',
      id: 'faq',
      eyebrow: 'FAQ',
      title: 'Questions about Artifacts',
      items: [
        [
          'What is the difference between a workspace file and an Artifact?',
          'A workspace file lives on your machine’s disk. An Artifact is a saved copy in your Happier Account, with versions, comments and sharing. Saving a file as an Artifact never changes the file.',
        ],
        [
          'Can an agent change my document on its own?',
          'No. An agent can suggest an edit and reply to comments. The change only lands when someone who can edit accepts it.',
        ],
        [
          'What happens to a comment when the text changes?',
          'The comment stays on the version it was made on. If the passage changed since, the thread says so and offers to attach it to the new text. Everyone who can open a shared Document can read its comments, while private Discussions keep their own audience.',
        ],
        [
          'Can I share an app an agent built?',
          'Yes. Share it with people or Teams, or turn on a public link. It opens in a sandbox with no sign-in, and with no network unless the app asks for it.',
        ],
        [
          'Where do I find them?',
          'Under Artifacts, with search, kinds, folders and Grid, List or Folders views. New ones also show up in your Inbox.',
        ],
        [
          'What does search look at?',
          'Titles. Filter by kind (documents and files, boards, widgets, prompts, workflows, roles, presets or memory) and by source, Saved by you or Shared with you, to narrow it down.',
        ],
        [
          'Do my folders change what other people see?',
          'No. Folders are yours alone. Filing something never changes it for the people it is shared with, and deleting a folder moves its items up a level instead of deleting them.',
        ],
        [
          'Can I take an Artifact out of Happier?',
          'Yes. Download it to your device, or have an agent write it into a session’s workspace. Prompts come out as Markdown files.',
        ],
        [
          'How much can I store?',
          'Settings › Storage shows what your Account keeps, versions included, and your biggest items. The server operator sets the limit and how many versions are kept.',
        ],
      ],
    },
  ],
  close: {
    guide: 'https://docs.happier.dev/organize/artifacts',
    title: 'Keep the good work your agents do.',
    text: 'Join the Happier 0.3 Alpha for versioned Artifacts, passage comments, suggested edits and safe sharing.',
    gaTitle: 'Install Happier and save your first Artifact.',
    gaText:
      'One MIT open-source workspace for all your agents, machines and the work they produce.',
  },
};
