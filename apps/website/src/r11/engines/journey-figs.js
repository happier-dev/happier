// The home's journey figures: the steps of "From first idea to production" that have no real Northwind capture yet (a
// Session talked through by Voice, Design variants, a Side Chat edit on the canvas, the chosen frame in a coding Session,
// a Social draft from Design, a post-deploy SEO crawl, Happier Analytics after a deploy) and the "Keep only what you use"
// plugin sheet. Each draws one idea as the app would show it, on one fictional
// project (Northwind, a coffee roaster's storefront, the same one /features/design draws). Strings only, so the server
// render (home.ts) and the client (home-long.js, day-strip.js) share one owner; armJourneyFigs() wires the one
// interaction a figure has. Nothing moves on arrival: every state's space is reserved and only a press changes it.
// Styles: public/r11/styles/components/journey-figs.css.

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');
const svg = (d, s = 14) =>
  `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const G = {
  pen: '<path d="M12 19l7-7 3 3-7 7z"/><path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18z"/><path d="M2 2l7.6 7.6"/><circle cx="11" cy="11" r="2"/>',
  chat: '<path d="M4 5h16v11H9l-5 4z"/>',
  diff: '<path d="M6 3v12"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="6" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
  inbox: '<path d="M3 13h5l1.5 3h5L16 13h5"/><path d="M5 5h14l2 8v6H3v-6z"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
  share:
    '<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="m8.2 10.8 7.6-4.6M8.2 13.2l7.6 4.6"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  spark:
    '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M5.6 18.4l2.8-2.8M15.6 8.4l2.8-2.8"/>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
  end: '<path d="M6 6l12 12M18 6 6 18"/>',
  wave: '<path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2"/>',
};
const bar = (glyph, title, meta) =>
  `<div class="jf__bar"><span class="jf__glyph">${svg(G[glyph], 15)}</span><b>${esc(title)}</b>${meta ? `<span class="jf__meta">${meta}</span>` : ''}</div>`;

/* ── Northwind's checkout, as a design frame ───────────────────────────────────────────────────────────────────────── */
const LINES = [
  ['House blend', '$16'],
  ['Pour-over filters', '$6'],
  ['Delivery', '$4'],
];
const field = (label, w = 1) =>
  `<span class="nw__f" style="--w:${w}"><i>${label}</i><u></u></span>`;
const summary = () =>
  `<span class="nw__sum" data-jf-target>${LINES.map(([n, p]) => `<span class="nw__ln"><i>${n}</i><i>${p}</i></span>`).join('')}<span class="nw__tot"><i>Total</i><b>$26</b></span></span>`;
/** One checkout layout. `kind`: one (everything in one column), split (summary beside the form), steps (one step at a time). */
function nwFrame(kind) {
  const head = `<span class="nw__brand"><b>Northwind</b><i>Coffee roasters</i></span>`;
  const pay = `<span class="nw__pay">${kind === 'steps' ? 'Continue to delivery' : 'Pay $26'}</span>`;
  if (kind === 'split')
    return `<span class="nw" data-kind="split">${head}<span class="nw__t">Checkout</span><span class="nw__cols"><span class="nw__form">${field('Email')}${field('Address')}${field('Card', 1)}${pay}</span>${summary()}</span></span>`;
  if (kind === 'steps')
    return `<span class="nw" data-kind="steps">${head}<span class="nw__steps"><b>1 Details</b><i>2 Delivery</i><i>3 Pay</i></span><span class="nw__peek"><i>3 items</i><b>$26</b></span>${field('Email')}${field('Name')}${pay}</span>`;
  return `<span class="nw" data-kind="one">${head}<span class="nw__t">Checkout</span>${field('Email')}${field('Card')}${summary()}${pay}</span>`;
}

/* ── 0 · Talk the idea through: a Session about the checkout, with a Voice conversation on it ─────────────────────── */
const SCOPE = [
  'Keep the order summary in view on phones',
  'Ask for email and address only, then payment',
  'Leave payment providers as they are',
];
function talkHTML() {
  return `<div class="jf jf--talk" data-jf="talk" role="group" aria-label="A Session about Northwind’s checkout, talked through with a Voice conversation: the agent proposes a three-point scope and asks to draft it in Design">
    ${bar('chat', 'Checkout drop-off on phones', 'northwind-web · Claude Code')}
    <div class="jf-talk">
      <p class="jf-talk__you">Checkout drops off on phones. Where do people give up, and what should we change first?</p>
      <div class="jf-talk__say">
        <p>Most phone visitors stop at <b>Details</b>. The order total stays hidden until the last step, and the form asks for nine fields before payment.</p>
        <div class="jf-talk__scope"><p class="jf-talk__k">Proposed scope</p><ol>${SCOPE.map((s) => `<li>${esc(s)}</li>`).join('')}</ol></div>
      </div>
    </div>
    <div class="jf-talk__voice">
      <span class="jf-talk__mark">${svg(G.wave, 16)}</span>
      <span class="jf-talk__line"><b>Speaking <small>1:42</small></b><span>Want me to draft it in Design first?</span></span>
      <span class="jf-talk__ib" title="Mute">${svg(G.mic, 15)}</span>
      <span class="jf-talk__ib jf-talk__ib--end" title="End">${svg(G.end, 15)}</span>
    </div>
  </div>`;
}

/* ── 1 · Designs and variants: compare three layouts, choose one ───────────────────────────────────────────────────── */
const VARIANTS = [
  { id: 'a', kind: 'one', name: 'One page', say: 'Everything in one column' },
  {
    id: 'b',
    kind: 'split',
    name: 'Summary beside',
    say: 'The order stays in view',
  },
  {
    id: 'c',
    kind: 'steps',
    name: 'Three steps',
    say: 'One question at a time',
  },
];
function variantsHTML() {
  const card = (v, i) =>
    `<button type="button" class="jf-var" data-jf-pick="${v.id}" aria-pressed="${v.id === 'b'}"><span class="jf-var__art">${nwFrame(v.kind)}</span><span class="jf-var__cap"><b>${String.fromCharCode(65 + i)} · ${esc(v.name)}</b><i>${esc(v.say)}</i></span></button>`;
  return `<div class="jf jf--variants" data-jf="variants" data-jf-chosen="b" role="group" aria-label="Three checkout layouts drafted by an agent in Design; choose one">
    ${bar('pen', 'Checkout variants', 'Northwind design system · 1440 and 390')}
    <div class="jf__seg" role="group" aria-label="Variant">${VARIANTS.map((v, i) => `<button type="button" data-jf-pick="${v.id}" aria-pressed="${v.id === 'b'}">${String.fromCharCode(65 + i)}</button>`).join('')}</div>
    <div class="jf-vars">${VARIANTS.map(card).join('')}</div>
    <div class="jf__foot"><span class="jf__note">Drafted by an agent using your brand rules</span><span class="jf__btn jf__btn--solid">Use <span data-jf-pickname>B · Summary beside</span></span></div>
  </div>`;
}

/* ── 2 · Edit the canvas from a Side Chat ──────────────────────────────────────────────────────────────────────────── */
function sideChatHTML() {
  return `<div class="jf jf--side" data-jf="side" data-state="before" role="group" aria-label="A Side Chat beside the Design canvas editing the selected Summary card">
    ${bar('pen', 'Checkout · B', 'Design')}
    <div class="jf-side">
      <div class="jf-side__canvas"><span class="jf-side__frame">${nwFrame('split')}</span></div>
      <div class="jf-side__chat">
        <div class="jf-side__head"><b>Side Chat</b><span class="jf__chip">${svg(G.pen, 12)}Design · Summary card</span></div>
        <p class="jf-side__you">Make the summary card stand out: a warmer fill, and the total on its own line.</p>
        <div class="jf-side__say"><p data-when="before">I’ll change only the selected layer: its fill and the total row.</p><p data-when="after">Done. The Summary card has the warm fill and a separate total row. Everything else is untouched.</p></div>
        <div class="jf-side__act"><button type="button" class="jf__btn jf__btn--solid" data-jf-apply aria-pressed="false"><span data-when="before">${svg(G.check, 13)}Apply edit</span><span data-when="after">${svg(G.undo, 13)}Undo</span></button><span class="jf__note" data-when="after">One step back, any time</span></div>
      </div>
    </div>
  </div>`;
}

/* ── 2b · Build: the chosen frame in a coding Session, in its own worktree, with a note on the diff ─────────────────── */
// One hunk of the change, as the diff view shows it: [old line, new line, sign, code]; `note` marks the line a note is on.
const HUNK = [
  [18, 18, ' ', 'export function OrderSummary({ lines, total }: Props) {'],
  [19, null, '-', '  return <details className="summary">'],
  [null, 19, '+', '  return <aside className="summary" data-sticky>'],
  [20, 20, ' ', '    {lines.map((l) => <Line key={l.id} {...l} />)}'],
  [21, null, '-', '    <Total value={total} compact />'],
  [null, 21, '+', '    <Total value={total} row="own" />', 'note'],
  [null, 22, '+', '    <PayButton total={total} />'],
];
const SUBS = [
  ['UI track', 'Codex', 'Done'],
  ['Test track', 'Claude Code', '12 passed'],
];
function buildHTML() {
  const ln = ([a, b, s, code, note]) =>
    `<li data-s="${s === '+' ? 'add' : s === '-' ? 'del' : 'ctx'}"${note ? ' data-note' : ''}><i>${a ?? ''}</i><i>${b ?? ''}</i><code>${s === ' ' ? '' : s}${esc(code)}</code></li>`;
  return `<div class="jf jf--build" data-jf="build" role="group" aria-label="The chosen checkout frame attached to a coding Session in its own Git worktree: two subagents finished the UI and test tracks, and a review note sits on one line of the diff">
    ${bar('diff', 'Build checkout B', 'northwind-web · worktree checkout-b')}
    <div class="jf-build">
      <div class="jf-build__ctx">
        <div class="jf-build__from"><span class="jf-build__frame">${nwFrame('split')}</span><span class="jf-build__cap"><i>From Design</i><b>Checkout · B</b><i>Frame and design system attached</i></span></div>
      </div>
      <div class="jf-build__diff">
        <ul class="jf-build__subs" aria-label="Subagents">${SUBS.map(([t, a, st]) => `<li><span><b>${t}</b><i>${a}</i></span><em>${svg(G.check, 12)}${st}</em></li>`).join('')}</ul>
        <p class="jf-build__file"><code>src/checkout/OrderSummary.tsx</code><span><b data-s="add">+38</b><b data-s="del">−12</b></span></p>
        <ol class="jf-dl">${HUNK.map(ln).join('')}</ol>
        <p class="jf-build__note"><span class="jf-build__av">You</span><span><b>Note on line 21</b>Keep the total on its own row on phones, too.</span></p>
      </div>
    </div>
    <div class="jf__foot"><span class="jf__note">1 note · branch nw/checkout-b</span><span class="jf__btn jf__btn--solid">Send notes to the Session</span></div>
  </div>`;
}

/* ── 3 · From a Design template to a Social draft ──────────────────────────────────────────────────────────────────── */
const graphic = (cls = '') =>
  `<span class="jf-gfx ${cls}" aria-hidden="true"><i class="jf-gfx__k">Faster checkout</i><b>Cart to coffee in three taps.</b><i class="jf-gfx__u">northwind.coffee</i><span class="jf-gfx__cup"></span></span>`;
function socialHTML() {
  return `<div class="jf jf--social" data-jf="social" role="group" aria-label="A launch graphic made from a Design template, waiting as a Social draft for your approval">
    <div class="jf-soc">
      <div class="jf-soc__tpl"><span class="jf-soc__label">${svg(G.pen, 13)}Launch template · 1080 × 1080</span>${graphic()}</div>
      <span class="jf-soc__to" aria-hidden="true">${svg(G.arrow, 18)}</span>
      <div class="jf-soc__draft">
        <div class="jf-soc__who"><span class="jf-soc__av">N</span><span><b>Northwind</b><i>Social draft</i></span><span class="jf-soc__ch"><i>LinkedIn</i><i>X</i></span></div>
        <p>Our updated checkout is live: from cart to coffee in three taps. Try it on your phone.</p>
        ${graphic('jf-gfx--thumb')}
        <div class="jf-soc__st"><span class="jf__needs"><i></i>Waiting for your approval</span><span class="jf-soc__btns"><span class="jf__btn">Schedule</span><span class="jf__btn jf__btn--solid">Approve</span></span></div>
      </div>
    </div>
  </div>`;
}

/* ── 4 · SEO after the deploy ──────────────────────────────────────────────────────────────────────────────────────── */
const CRAWL = [
  {
    path: '/checkout',
    what: '<code>noindex</code> added',
    was: 'index',
    now: 'noindex',
    needs: true,
  },
  {
    path: '/checkout/confirm',
    what: 'Meta description empty',
    was: '“Fresh-roasted…”',
    now: 'none',
    needs: true,
  },
  {
    path: '/blog/pour-over-guide',
    what: 'Title changed',
    was: 'Pour-over guide',
    now: 'How to brew pour-over',
  },
];
function seoHTML() {
  return `<div class="jf jf--seo" data-jf="seo" role="group" aria-label="The crawl after a deploy compared with the last release, flagging an accidental noindex on /checkout">
    ${bar('search', 'SEO · northwind.coffee', 'Crawl after v1.4.2 · compared with v1.4.1')}
    <div class="jf-seo__sum"><span><b>48</b> pages crawled</span><span class="jf-seo__bad"><b>2</b> need you</span><span><b>1</b> change</span></div>
    <ul class="jf-seo">${CRAWL.map((r) => `<li${r.needs ? ' data-needs' : ''}><code class="jf-seo__p">${r.path}</code><span class="jf-seo__w">${r.what}</span><span class="jf-seo__d"><s>${esc(r.was)}</s>${svg(G.arrow, 11)}<b>${esc(r.now)}</b></span></li>`).join('')}</ul>
    <div class="jf__foot"><span class="jf__note">Search Console connected · trends beside each release</span><span class="jf__btn">Open in a Session</span></div>
  </div>`;
}

/* ── 5 · Happier Analytics in the app ──────────────────────────────────────────────────────────────────────────────── */
const FUNNELS = [
  {
    name: 'Checkout',
    steps: [
      ['Cart', 100],
      ['Details', 71],
      ['Payment', 58],
      ['Paid', 46],
    ],
    say: '46% paid · was 38% before v1.4.2',
  },
  {
    name: 'Subscribe',
    steps: [
      ['Plans', 100],
      ['Choose', 44],
      ['Paid', 12],
    ],
    say: '12% subscribed · no change',
  },
];
const funnel = (f, cls = '') =>
  `<div class="jf-fun ${cls}"><div class="jf-fun__h"><b>${esc(f.name)}</b><i>${esc(f.say)}</i></div><ol>${f.steps.map(([n, v]) => `<li style="--v:${v}"><span>${esc(n)}</span><i></i><b>${v}%</b></li>`).join('')}</ol></div>`;
function analyticsHTML() {
  return `<div class="jf jf--ins" data-jf="ins" role="group" aria-label="Two funnels and a before-and-after comparison of checkout latency that started a diagnosis Session">
    ${bar('chart', 'Product analytics · Northwind', 'Last 7 days · deploy v1.4.2 marked')}
    <div class="jf-ins">
      <div class="jf-ins__funs">${funnel(FUNNELS[0])}${funnel(FUNNELS[1], 'jf-fun--second')}</div>
      <div class="jf-ins__cmp">
        <div class="jf-fun__h"><b>p95 · POST /checkout/confirm</b><i>7 days before and after v1.4.2</i></div>
        <div class="jf-cmp"><span style="--v:.42"><i>Before</i><u></u><b>412 ms</b></span><span style="--v:.7" data-up><i>After</i><u></u><b>690 ms</b></span></div>
        <p class="jf-ins__q">Slowest query: <code>orders by customer</code> 180 → 520 ms</p>
        <div class="jf-ins__alert"><span class="jf__needs"><i></i>Above your 25% threshold · diagnosis Session started</span><span class="jf__btn jf__btn--solid">Open diagnosis</span></div>
      </div>
    </div>
  </div>`;
}

/* ── Keep only what you use: built-in plugins switched off, your own tools kept ────────────────────────────────────── */
const PLUGINS = [
  {
    id: 'design',
    name: 'Design',
    say: 'Canvas, variants and templates',
    glyph: 'pen',
  },
  { id: 'seo', name: 'SEO', say: 'Crawls and Search Console', glyph: 'search' },
  {
    id: 'social',
    name: 'Social',
    say: 'Drafts and publishing',
    glyph: 'share',
  },
];
const RAIL = [
  { id: 'sessions', name: 'Sessions', glyph: 'chat' },
  { id: 'reviews', name: 'Reviews', glyph: 'diff' },
  { id: 'triage', name: 'Triage', glyph: 'inbox', meta: 'Sentry · PostHog' },
  ...PLUGINS.map((p) => ({
    id: p.id,
    name: p.name,
    glyph: p.glyph,
    plugin: true,
  })),
];
/** `off`: plugin ids that start switched off (a still figure of the result, as the your-stack story's Trim step shows). */
function modHTML({ off = [] } = {}) {
  return `<div class="jf jf--mod" data-jf="mod"${off.length ? ' data-some-off' : ''} role="group" aria-label="Built-in plugins switched on and off, and the workspace they appear in">
    <div class="jf-mod">
      <div class="jf-mod__set">
        <p class="jf-mod__t">Built-in plugins</p>
        <ul class="jf-mod__list">${PLUGINS.map((p) => `<li><span><b>${p.name}</b><i>${p.say}</i></span><button type="button" class="jf-sw" role="switch" aria-checked="${!off.includes(p.id)}" data-jf-switch="${p.id}" aria-label="${p.name}"><i></i></button></li>`).join('')}</ul>
        <p class="jf-mod__t">Your tools</p>
        <ul class="jf-mod__tools"><li><b>Sentry</b><i>Connected</i></li><li><b>PostHog</b><i>Connected</i></li><li><b>Linear</b><i>Through MCP</i></li></ul>
      </div>
      <div class="jf-mod__ws">
        <p class="jf-mod__t">Your workspace</p>
        <ul class="jf-mod__rail">${RAIL.map((r) => `<li data-rail="${r.id}"${r.plugin ? ' data-plugin' : ''}${off.includes(r.id) ? ' data-off' : ''}>${svg(G[r.glyph], 15)}<b>${r.name}</b>${r.meta ? `<i>${r.meta}</i>` : ''}</li>`).join('')}</ul>
        <p class="jf-mod__kept" aria-live="polite"><span>Saved data kept · turn back on anytime.</span></p>
      </div>
    </div>
  </div>`;
}

// Each figure sits in its own size container, so it recomposes by the width it is given (a home plate, a phone, a day
// strip card), not by the viewport.
const wrap = (html) => `<div class="jfw">${html}</div>`;
const FIGS = { talk: talkHTML, variants: variantsHTML, side: sideChatHTML, build: buildHTML, social: socialHTML, seo: seoHTML, ins: analyticsHTML, mod: modHTML };
/** A journey figure by id (talk, variants, side, build, social, seo, ins, mod). */
export const journeyFigHTML = (id) => (FIGS[id] ? wrap(FIGS[id]()) : '');
/** The sheet for the home's "Keep only what you use" section (server-rendered in home.ts), and the your-stack story's Trim
 *  step with some plugins already off (`off`). */
export const modularFigHTML = (opts) => wrap(modHTML(opts));

/** Wire every figure under `root`: one delegated listener, idempotent. */
export function armJourneyFigs(root = document) {
  if (!root || root.__jf) return;
  root.__jf = true;
  root.addEventListener('click', (e) => {
    const pick = e.target.closest('[data-jf-pick]');
    if (pick) {
      const fig = pick.closest('[data-jf]'),
        id = pick.dataset.jfPick;
      fig.dataset.jfChosen = id;
      fig
        .querySelectorAll('[data-jf-pick]')
        .forEach((b) =>
          b.setAttribute('aria-pressed', String(b.dataset.jfPick === id)),
        );
      const i = VARIANTS.findIndex((v) => v.id === id),
        name = fig.querySelector('[data-jf-pickname]');
      if (name && i >= 0)
        name.textContent = `${String.fromCharCode(65 + i)} · ${VARIANTS[i].name}`;
      return;
    }
    const apply = e.target.closest('[data-jf-apply]');
    if (apply) {
      const fig = apply.closest('[data-jf]'),
        on = fig.dataset.state !== 'after';
      fig.dataset.state = on ? 'after' : 'before';
      apply.setAttribute('aria-pressed', String(on));
      return;
    }
    const sw = e.target.closest('[data-jf-switch]');
    if (sw) {
      const fig = sw.closest('[data-jf]'),
        on = sw.getAttribute('aria-checked') !== 'true';
      sw.setAttribute('aria-checked', String(on));
      fig
        .querySelector(`[data-rail="${sw.dataset.jfSwitch}"]`)
        ?.toggleAttribute('data-off', !on);
      fig.toggleAttribute(
        'data-some-off',
        !!fig.querySelector('[data-jf-switch][aria-checked="false"]'),
      );
    }
  });
}
